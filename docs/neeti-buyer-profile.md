# P1-1 buyer profile foundation

Local implementation checkpoint for issue #712, based on P0-7 fd04ae20. This is
not a complete slice, runtime activation or release approval.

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

- Integrate current main after #711 (capture health), preserving both behaviours.
- Add append-only profile decisions with tenant/lead constraints, retry keys,
  revision checks and audit; expose permission/origin-protected read/write APIs.
  Register every new migration/table in exact inventory and backup/restore
  parity contracts before PR verification.
- Wire create/edit/detail/list cards, form ingestion and reviewed call write-back
  with provenance and undo. Check EN/hi/mr, light/dark and phone layouts.
- Obtain an authoritative buyer-score policy, implement its versioned formula
  and labelled per-call intent provenance, then wire threshold/settings, smart
  views and Home/queue counts. Preserve unknown scores as unknown.
- Run touched backend/full web/browser checks and normal unchanged PR CI; one
  P1-1 PR only when the entire slice is reviewable. Driver merges/releases.
- Record staging and real-phone proof only against actual supplied builds and
  accounts. The prior P0-6/P0-7 deployed proof is still pending separately.

Tests use fictional buyer statements and a disposable local test database.
