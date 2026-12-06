# Built-in lead exposure contract (L3-01a)

This change adds an independently testable policy contract. It does not install
an HTTP route, alter a role, change an existing response or enable a feature.
L3-01 remains incomplete until the API/export/UI integration passes its matrix.
No full B-178, F-262 or F-219 closure is claimed.

The named split boundary is **policy contract → authenticated adapters**.
SX-LANE1's existing P1-5 work owns the list/detail/export API and UI paths;
open PRs #735/#747 additionally hold the lead sheet/store/contracts. This change
avoids those files rather than adding a second lead/export implementation.

## Security contract

`ActorFacts` comes from current server-side state: authenticated person/session,
selected tenant, current membership and its existing role. Activity and PII
permission default to false. Never accept these facts from a request, local
storage, a cached role or an export/reveal token. The trusted adapter must verify
session expiry/revocation, person status, membership status/end time and the
workspace itself before creating the facts. This helper does not query the DB.
Before any identity comparison or capability lookup, it requires UUID objects for person, session, selected tenant, membership
person and membership tenant. Missing, empty, malformed and string IDs deny;
trusted adapters must resolve them to canonical UUIDs first.

`LeadFacts` comes from a tenant-scoped canonical record query. All roles,
including owners, require the same tenant and active membership. Working members
read their own or self-created unassigned leads. The existing duplicate-merge
“worked before” exception is an explicit, actor-bound, direct read only: the
adapter must verify the canonical lineage/time-bounded query before setting
`worked_before_person_id`. It never permits contact, mutation, export or broader
list/count queries; expired/unverified evidence is omitted and access denies. Team readers use the
existing `team.view` capability. Normal reads deny leads in the Bin; bin/restore
needs its own privileged adapter. Existing archive/sandbox rules stay with their
existing query; the policy does not invent a new sandbox or archive permission.

The role map is `tenancy.roles`, unchanged. Sales manager (`manager`) retains
working privileges. Viewer (`viewer`) is the existing read-only seat and can
read the team's approved fields; it cannot call, message, edit, assign or
export, including a record it owns. Finance, learner, unknown and invented
support/agent role names do not gain lead access.

The contract requires explicit `pii_permitted` server-side permission in addition
to record access. This is a field capability, not a grant to another workspace
or a new role. The integration must preserve the approved field visibility
(including the settled manager's read access and existing phone-list setting),
with review before any new masking default. When false, personal/contact/free
text fields are absent, and calling/messaging/full export deny. A reveal must
later authorize individual fields; it must never turn this boolean on globally.

`project` copies only named built-in scalar fields. Unknown fields, raw source
payloads, upstream source references, history bodies and typed/nested fields are
absent. A missing/mismatched canonical lead ID refuses the entire projection;
the canonical lead ID and tenant must be UUID objects. The presentation must
explicitly contain a UUID lead ID equal to the canonical record. Nullable
ownership stays valid and never matches an invalid actor. Canonical ownership
overrides presentation data. Output fields are immutable.
Actions are returned separately and cannot be injected by raw input data.

Basic exports omit contact identifiers, free text and staff identifiers. Full
exports require `org.manage` plus explicit PII permission. Those are proposed
contract permissions for review before adapter activation, not changes to any
existing deployed export behavior. A full request never falls back to basic.
Viewer exports deny. Existing export reason, formula protection, freezing,
consent, audit and formatting controls must remain intact.

`require_action` checks fresh facts immediately before writes, in addition to
existing command, consent and dispatch guards. It never sends, writes or grants
ownership by itself. Commands that edit particular fields must also validate
those field IDs against the policy; an edit capability alone does not authorize
changing a withheld field. Unknown actions deny.

`require_query_fields` validates list/filter/sort/export columns before any lead
row is loaded and returns the tenant/person/team predicate contract. The adapter
must apply that tenant, exclude the Bin, and for non-team actors require an
owned or self-created unassigned record. `require_fields` adds an exact-record
check for detail/record operations.
It returns one safe error without field names, values, record IDs or internal
reasons. `project_page` rejects a mixed-scope page as a whole; it never silently
filters rows and exposes a partial count. Every page row must satisfy ordinary
team/owner/self-created-unassigned scope, even when verified history would
permit a direct read. Even an empty page must pass actor and purpose checks. The adapter must apply scope and field restrictions to SQL
predicates, facets, searches and totals **before** querying; projection does
not authorize an otherwise unrestricted count. Internal `Denial` codes are for
value-free audit/metrics, not customer HTTP error bodies.

## Required integration acceptance (L3-01b)

1. Rebase after the owned paths are released. Use the existing authenticated
   `desk_for` / `LeadDesk` seams; do not install a second authorization engine or
   transform unrelated responses in middleware.
2. Build fresh facts from current person/session/membership and canonical lead
   rows. Recheck tenant and exact record scope independently of query parameters.
3. Apply the same policy to list, detail and basic/full exports. Adapt nested
   lead-row/detail DTOs explicitly; do not flatten and forward entire models or
   raw payloads. The initial helper intentionally does not authorize history,
   dynamic fields, other phone numbers, tasks, duplicate hints or nested DTOs.
4. Map the returned actions into existing client types and controls. Preserve
   per-action business checks. Review-only UI cannot substitute for server-side
   refusal at direct HTTP write endpoints, including chat/call/ownership routes.
5. Prove owner/admin/manager/member/viewer/disabled/foreign-tenant matrix at HTTP
   level, deep links, role revoke, cross-record source data, no forbidden field
   or count/error leaks, basic/full export checks and fresh download permissions.
6. Preserve no-store/private response headers and workspace cache clearing.
   Check existing clients tolerate absent fields without reintroducing secrets
   through fallback raw response spreading.
7. Capture the integrated manager lead/chat controls at 360/390/1440, light/dark,
   review with the UX rubric and save staging proof. No screenshots are claimed
   for this contract-only change.

After this boundary is integrated, L3-02 may add a session-bound, reasoned,
exact-record/field reveal with at most 15 minutes' life and immediate revoke;
it must not transfer to export. L3-03 needs scoped approval/expiry/revoke and
append-only read receipts, never a new global `support` role or unrestricted
cross-tenant lookup. Reserved migration 0175 remains unused.

## Focused verification

`tests/unit/lead_desk/test_field_access.py` has a synthetic role/purpose/scope
matrix with independent explicit expected projections. It tests disabled actors,
logout, membership-person/tenant binding, foreign-tenant owner denial, ownership
changes, self-created unassigned reads, verified duplicate-history read-only
access without contact/export/query expansion, read-only direct commands, PII masking,
full/basic export separation, pre-query tenant/ownership/field plans without
preloaded records, unknown fields/actions/purposes, mixed pages,
empty-page denial, malformed/paired-missing actor and canonical record IDs at
every boundary, complete field sets for each PII/purpose combination, explicit
recording/recording URL refusal (including owner/admin), denied money fields,
immutable outputs and uniform errors. These are policy unit
tests, not endpoint, database, staging, installed-phone or production proof.
