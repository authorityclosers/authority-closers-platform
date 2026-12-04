# P1-1 buyer profile foundation

Local implementation checkpoint for issue #712, integrated with main a0da0c13.
This remains an incomplete slice awaiting runtime extraction activation, approved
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
Undo appends the previous snapshot only while the named manual or reviewed-call decision remains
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

## Creation and list summaries

The optional `buyer_profile` on `NewLead` is strictly validated and saved in the
same transaction as a new lead. The existing short name/phone path stays short;
Buyer profile opens a separate optional section using the same fields as edit.
Initial profile choices are manual decisions. A duplicate lead with buyer fields
returns a conflict and rolls back; adding a number never edits an existing buyer
profile. Exact creation retries check the creator and full normalized request
fingerprint. A concurrent command-id collision rolls back rather than returning
an unhandled database error.

The existing authorized lead rows now include a small buyer projection, loaded
in one tenant-scoped query per page. Desktop, phone rows and the work queue show
saved BHK/budget/timeline/location when present. Private detail fields such as
occupation are excluded. Empty profiles add no summary; unknown scores stay
unknown. Existing row measurement handles the extra phone summary line.

## Explicit review of saved call requirements

`GET .../buyer-profile/requirements` reads only existing saved real-estate pack
objects belonging to that lead. It never starts analysis or calls a provider.
`POST .../requirements/review` takes selected object ids and server-issued content
tokens plus the opening lead revision. Browser-supplied profile values are not
accepted through this route. The person sees current saved fields, proposed
values, copied transcript evidence and call dates; nothing is preselected.

Reads and Apply recheck recording admission/permission, newest retained C2
revision, exact bounded evidence, current object/decision/erasure state, and
effective sensitive marks, including shared transcript revisions across duplicate
uploads and explicit release chains. Call decisions follow their supersession
chain rather than request timestamps. Older object versions, rejected/edited facts, missing evidence,
withdrawn permissions, stale transcripts and erased content cannot be applied.
All selected values validate together against the saved profile; conflicting
requirements or an inverted combined budget refuse the whole write.

Apply records a new `reviewed_call` profile decision and content-free audit
metadata. Provenance identifies the pack, objects, recordings, checkpoint,
transcript revision, content token and segment/time references; it does not
copy transcript quotes into the profile ledger. Unselected profile fields and
manual values stay saved. Explicitly selected replacements update those fields.
Undo is append-only and only works while this remains the latest profile
change. New snapshots retain and restore the opening field provenance as well
as values, including fields whose value did not change during review. Older
snapshots without that lineage retain the conservative legacy undo markers. Normal lead ownership, role, tenant, origin, retry and revision guards
apply. Review retains selection after transient failure and offers reload for
conflicts. Read-only historical access does not disclose new call quotes.

This path is ready for saved pack objects; the current default fast/deep
pipelines still do not generate them. Do not claim automatic extraction or
F-126 deployed parity from the fictional saved-object tests. Runtime pack
selection/activation still needs its controlled integration and verification.

## Remaining in this same slice

- Complete controlled runtime real-estate pack selection, preserving consent,
  retention, provenance and provider gates. No real calls have been processed
  externally by this work. Project matching remains P1-2 F-192.
- Obtain an authoritative buyer-score policy, implement its versioned formula
  and labelled per-call intent provenance, then wire threshold/settings, smart
  views and Home/queue counts. Preserve unknown scores as unknown.
- If later work needs a new migration/table, register its exact inventory and
  backup/restore parity contracts before PR verification. This checkpoint uses
  existing tables and introduces no migration.
- Finish ordinary local checks and unchanged required PR CI for the complete
  slice. Driver merges/releases. Record deployed and phone proof only against
  actual supplied builds/accounts; prior P0-6/P0-7 proof remains pending.

Tests use fictional buyer statements and a disposable local test database.
