# Lead list tools

Sellers can narrow a lead list by catalogue item, campaign, ad set, ad, form, social page or import file. The choices come from leads they may read. The same selection is kept in links, saved views, bulk jobs and exports. Downloads use the displayed side, work view and resolved stage; list sorting stays out of the export contract. Calendar month presets use the business timezone, including year boundaries. Import receipts link to the file's own leads and side.

The Leads menu downloads CSV or Excel. “Ready to import” includes contact fields; “Contact and work details” adds stage, a familiar source label, its original source kind and dates. Each file has at most 2,000 leads, matching the importer limit. CSV cells cannot run formulas, and Excel cells are text. A download writes an audit event with count, format and preset; contact data and search text stay out of the audit.

The removal sheet counts leads, calls, notes, tasks and meetings. Its action moves leads to the Bin and preserves history. The existing restore flow brings them back. Alternate numbers can be edited in Details; calling from the lead, list or swipe asks “Which number?” and uses the existing tracked phone bridge. Numbers can also be copied. Native pins, recording matching, phone history and outcome fill accept the same numbers. Unpinned shared numbers stay unmatched; ownership and workspace checks still apply.

Notes support bold, italic and lists as safe text. A note with a follow-up time adds one call-back task in the same transaction, including when a request is retried. History chips show counts and narrow calls, chats, meetings, notes and stages. The lead shows when it entered its stage, its stage path, source details and answers to later enquiries. Optional starter tag labels are held in industry pack config. Stable creation commands preserve renamed tags on repeat installs; creation audits keep the starter pack and version.

Existing quick-add duplicate checks and right-call/left-message swipe and hold actions are reused.

## Validation

- `tests/unit/lead_desk/test_list_tools.py`: importer round trips and source-projection ports, including formula protection, alternate numbers, nested ad metadata, workspace correlation and business month boundaries.
- `tests/database/test_lead_desk_list_tools_postgresql.py`: HTTP filter/export/re-import/audit, seller scope, note/task retries, impact counts, alternate-number tracking and shared-number rejection. Requires disposable PostgreSQL; run by normal CI.
- `app/leads/list-tools.test.tsx`: safe note rendering, chosen number and mounted history chips.
- Existing quick-add, delete/Bin, note and saved-view regression tests.
- `scripts/leads/list-states-proof.mjs`: empty timeline, source retry card and pending impact counts in both themes at all three widths.
- `scripts/leads/list-tools-proof.mjs`: actual components at 360/390/1440, light/dark, overview and four overlays. Asserts no horizontal overflow or browser errors and checks Back closes each overlay.

Local fictional browser evidence is under `/home/acdev/orch/out/sx-lane1/P1-5/screenshots/` on ac. It is component review evidence, not staging or real-phone proof. Staging export/re-import and native tracked dial/swipe recordings remain release checks. No migration or production data change is needed.

Source adaptation and translated case provenance: `THIRD_PARTY/GROWTH-OS.md`. Durable export jobs and central field projections remain L3 follow-on work.
