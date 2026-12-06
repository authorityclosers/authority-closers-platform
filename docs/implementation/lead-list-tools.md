# Lead list tools

Sellers can narrow a lead list by catalogue item, campaign, ad set, ad, form, social page or import file. The choices come from leads they may read. The same selection is kept in links, saved views, bulk jobs and exports. Downloads use the displayed side, work view and resolved stage; list sorting stays out of the export contract. Calendar month presets use the business timezone, including year boundaries. Import receipts link to the file's own leads and side.

The Leads menu downloads CSV or Excel. “Ready to import” includes contact fields; “Contact and work details” adds stage, a familiar source label, its original source kind and dates. Each file has at most 2,000 leads, matching the importer limit. CSV cells cannot run formulas, and Excel cells are text. A download writes an audit event with count, format and preset; contact data and search text stay out of the audit.

Export selection reads at most 2,001 IDs. If intake adds matching leads after the count and takes the selection past 2,000, the request asks for fewer leads before reading contacts. It never cuts the download short to fit the cap. The final contact count is checked too. Catalogue choices and filters include normalized interest, covering title-case import headers and form answers alongside stored JSON aliases. “This month” charts run from the first through today; “Last month” charts cover the whole prior month. Date inputs and chart ranges use the API's India business timezone, including on phones set to another timezone.

The removal sheet counts leads, calls, notes, tasks and meetings. Its action moves leads to the Bin and preserves history. The existing restore flow brings them back. Alternate-number API writes and number-choice components are prepared; the lead-sheet wiring is deferred until the email change merges. Native pins, recording matching, phone history and outcome fill accept the same numbers. Unpinned shared numbers stay unmatched; ownership and workspace checks still apply.

Safe note-formatting components and an atomic note/follow-up API are prepared. A note with a follow-up time adds one call-back task in the same transaction, including when a request is retried. Lead-sheet wiring for these tools, number editing/picking/copy, stage age/path, source details, later enquiry answers and history count chips is deferred to a separate follow-up after the email PR merges. Optional starter tag labels are held in industry pack config. Stable creation commands preserve renamed tags on repeat installs; creation audits keep the starter pack and version.

Existing quick-add duplicate checks and right-call/left-message swipe and hold actions are reused.

## Validation

- `tests/unit/lead_desk/test_list_tools.py`: importer round trips and source-projection ports, including formula protection, alternate numbers, nested ad metadata, workspace correlation, business month boundaries and simulated count/ID-read interleavings at the export cap.
- `tests/database/test_lead_desk_list_tools_postgresql.py`: HTTP filter/export/re-import/audit, title-case CSV and Meta form catalogue choices/results, seller scope, note/task retries, impact counts, alternate-number tracking and shared-number rejection. Requires disposable PostgreSQL; run by normal CI.
- `app/leads/arrival.test.tsx`: calendar-month chart ranges, year boundaries, leap February, custom range precedence and a device timezone different from the business timezone.
- `app/leads/list-tools.test.tsx`: safe note rendering and chosen number. Deferred lead-sheet integration cases are saved with the local follow-up commit.
- Existing quick-add, delete/Bin, note and saved-view regression tests.
- `scripts/leads/list-states-proof.mjs`: source retry card and pending impact counts in both themes at all three widths.
- `scripts/leads/list-tools-proof.mjs`: actual components at 360/390/1440, light/dark, overview and four overlays. Asserts no horizontal overflow or browser errors and checks Back closes each overlay.

Local fictional browser evidence is under `/home/acdev/orch/out/sx-lane1/P1-5/screenshots/` on ac. It is component review evidence, not staging or real-phone proof. Staging export/re-import and native tracked dial/swipe recordings remain release checks. No migration or production data change is needed.

Source adaptation and translated case provenance: `THIRD_PARTY/growth-os/L1.md`. Durable export jobs and central field projections remain L3 follow-on work.

The current PR deliberately leaves `lead-sheet.tsx` byte-identical to main to release the email PR's file ownership. Earlier lead-sheet screenshots cover the deferred version, not the current PR. No F-row is closed by this split.
