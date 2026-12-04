# Industry pack foundation (P1-0a)

An owner or admin explicitly chooses a workspace business type and subtype. The eight
versioned packs reuse the existing journey template IDs. Choosing or dismissing the offer
never installs stages, changes report defaults, or starts provider analysis. Signup asks
for the pack before offering the existing, separately confirmed stage selection. Settings
keeps an explicit business-type action after the one-time offer has been dismissed.

An organisation with no selection retains the existing feature defaults, lead JSON,
stages, words and reports. `feature_enabled(..., legacy=existing_behavior)` preserves the
caller's default exactly until a pack is selected. Real estate enables the eight declared
real-estate capabilities; other packs default them off. Explicit admin overrides remain
subject to each capability's existing plan, permission and provider gates. This foundation
provides the switch authority; later P1 slices consume it as their capabilities land.

## Persistence and recovery

Migration 0172 adds `lead_desk_pack_settings`, `lead_desk_field_definitions` and
`lead_desk_field_values`. They contain append-only revisions, command/request identities,
actors and timestamps, scoped to the organisation. Value snapshots retain definitions and
inactive-pack values. Archiving a definition hides it and refuses new writes without deleting
its history. Field types/subtype restrictions cannot change in place; sensitive fields
cannot become nonsensitive. Stage history remains in the existing journey system.

There is no backfill or automatic selection. Upgrade the database before deploying the API.
Downgrade locks all three tables and refuses after any history exists. The exact v136 row
count contract is registered in backup, restore drill and Restic restore proof, preserving
all previous recovery contracts.

## Shared field contract

The immutable version1 registry comes from the approved eight-pack/97-field manifest.
Other retains the approved automotive and general subtypes. Forms, direct API writes, CSV,
webhook, connected Meta Page intake and mapped website/sheet intake share one validator.
Money accepts exact rupees or lakh/crore; numeric ranges, ambiguous amounts, invalid dates,
unknown choices and offset-free datetimes are refused. REST booleans remain booleans;
CSV/form cells have explicit conversions. Exported lists use JSON arrays inside CSV cells
to preserve separators; mapped Meta answers retain their arrays. Empty lists mean unset,
while zero and No retain their values. Project links reserve UUID typing and refuse
nonempty writes until P1-2 provides workspace-scoped project authority.

Owners/admins manage definitions, grouping, options, roles, sensitivity and archival.
Members write only visible fields on accessible leads. Viewers/finance retain the existing
read-only guard. Values are projected by role on every read, filter, list and export.
Sensitive values are excluded from exports, and all custom values lack ad-platform
authority. Mapped cells are stripped from the generic lead payload before ingestion; audit
and generic timeline events record changed field keys rather than private values.

Typed fields appear on Add lead, lead detail, optional list columns, field filters, saved
views, imports and page-field CSV export. The previously hidden column picker becomes
available only when workspace fields exist, preserving the unconfigured list's appearance.
Export operates on at most200 accessible leads;
spreadsheet formula prefixes are escaped. Bulk selection uses exactly the same field
predicate. Saved views with inaccessible field predicates are withheld from that role.
Sensitive fields support presence filters only, preventing sensitive values entering URLs
or shared saved-query payloads.

Source mapping discovery includes connected Meta Pages and websites but returns no source
keys or configuration. Existing mappings retain known inactive-pack values across pack
switches; new mappings use the current visible catalog. Contact/source-ID headers stay on
the existing core mapping path. Existing unconfigured intake retains its original path.
Once fields are configured, source-key writes require declared admin mappings; source
senders cannot bypass hidden-field permissions with an embedded custom_fields object.
Mapping edits and connected intake lock source before organisation to avoid opposing
lock orders. Unchanged form saves retain field provenance and leave the lead revision
and timeline unchanged, while recording the request receipt. Shared view layouts project
field-column keys by the reader's role.

The catalog and private values remain in memory. Workspace generation, tenant IDs, opening
revisions and catalog hashes fence late reads, saves, imports and exports. Catalog refreshes
do not advance an open editor's expected revision or replace its draft. Invalid Add lead
fields and duplicate creation roll back atomically.

## HTTP surfaces

All routes remain under `/v1/lead-desk` with the existing session, origin, tenant, visibility
and read-only checks. New configuration writes also bind the explicit tenant ID.

- `GET/PUT /industry-pack`, `GET /industry-packs`.
- `GET /field-catalog`, `GET/PUT /field-definitions`.
- `GET/PUT /leads/{id}/fields`, `POST /leads/{id}/fields/export`.
- `GET /lead-fields?lead=<id>`, `POST /lead-fields/export` (CSV).
- `GET /field-mapping-sources`, `GET/PUT /sources/{id}/fields`.
- Existing Add lead/import and list/filter contracts accept optional field inputs.

These API/catalog projections are the shared read contract for future Ask AI consumers.
IP-04 whole-app wording, IP-06 provider extraction/writeback, IP-07 starter content,
IP-09 stage-map switching and IP-08 reminders remain assigned to the later approved slices.
No AI provider is activated and no official buyer score is invented here. Existing
P1-1 profile/review/runtime work remains preserved for adaptation to this engine.

## Verification and evidence

Meaningful coverage exercises all pack/subtype choices, exact numeric parsing, hidden-role
reads/writes/views, sensitive exports and payloads, command retries/concurrency, stale
catalogs, foreign IDs, atomic creation/rollback, real Meta and mapped sheet intake, field
filters and bulk selection, used-history downgrade and all three recovery consumers.
Browser proof uses real components with intercepted fictional APIs, labelled local.
Deployed staging/real-phone evidence and normal unchanged PR CI are separate gates.
