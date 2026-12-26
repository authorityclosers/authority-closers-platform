# Admin actions: one definition, every channel

Owner, 10 Dec 2026: every Sales X-Ray feature should have an admin-level way to do it, a superadmin CLI command plus superadmin MCP and API access, down to small things like an organisation's logo or anyone's photo. Org admins get the same actions for their own organisation through scoped API keys, never a shared superadmin login.

- Code: `packages/python/ac_platform/admin_actions/`
- Coverage, generated: `docs/ops/ADMIN-COVERAGE.md` and `docs/ops/admin-coverage.json`
- Tests: `tests/unit/admin_actions/`, `tests/integration/test_admin_actions_postgresql.py`

## How an action works

An action is defined once, with `@action(...)` in `admin_actions/`. The definition holds:

- a strict input model (no unknown fields);
- the lowest tier that may run it: `org_admin`, `operator` or `superadmin`;
- for org keys, the key scope it needs;
- whether it changes data, and whether that change is destructive or bulk;
- the coverage rows it closes (`covers=`);
- a handler that reads the state before, makes the change through the app's own service, and reads the state after.

`admin_actions/runner.py` is the only code that runs a handler. It always does the same steps:

1. **Permission.** The caller's tier must allow the action. An org key needs the action's scope and reaches only its own organisation. The platform's own workspaces are refused.
2. **Input.** The input is checked against the model. A bad input returns 422 with the field at fault.
3. **Rate limit.** Each person may run 30 changes and 120 reads a minute. This is on top of the per-key HTTP limits.
4. **Dry run by default.** The handler runs inside a savepoint that is rolled back, so you see the exact `before` and `after` and nothing changes. Images are checked but not stored, and no e-mail is queued.
5. **Apply.** Applying needs `apply: true`, a `reason` (3 to 200 characters) and a `request_id`. Sending the same `request_id` again replays the first answer and changes nothing.
6. **Audit.** Every applied change appends one `admin_action.applied` event to the organisation's audit chain. It records who ran it, their tier, the channel (api, mcp, cli or web), the key prefix, the input, before, after, the undo and the reason. Secrets never reach the event: fields named like `password`, `token` or `api_key` are dropped, images are kept only as a digest, and key-shaped strings are masked in all output. Superadmin reads of another person's view (`people.view_as`) are audited as `admin_action.read`.
7. **Undo.** `admin.undo {run_id}` runs the undo that the original run recorded, through the same checks, dry run first. Each run can be undone once. Some changes record why they cannot be undone instead: an e-mail cannot be unsent, ended sessions cannot be restored, and a replaced photo is not kept.
8. **Snapshots.** A `bulk` action that would change more than 200 rows on staging or production refuses with 428 until you pass `snapshot_reference`, the id of a production snapshot taken first. Nothing changes when it refuses. Smaller changes, and every single-row change, keep their full before-state in the audit event, which is what undo uses. Bulk lead changes also keep the app's own 30-minute bulk Undo.

## Who may run what

| Tier | Who | How they sign in | Reaches |
| --- | --- | --- | --- |
| superadmin | The owner's accounts only: `admin_actions/superadmins.py` lists them by e-mail SHA-256. They also need `platform_organisations_manage`. | Admin session, or an Admin staff key (`ac_live_`) with `operator:read` and `operator:write` | Every action, every organisation |
| operator | Anyone holding `platform_organisations_manage` (changes) or `platform_tenants_read` (reads), for example Dipak | Same as superadmin | Every action except the superadmin ones |
| org_admin | An organisation's own API key (`sxk_`) held by its owner or an admin | `Authorization: Bearer sxk_...` | That organisation only, and only actions whose scope the key holds |

New key scope: `org:manage` covers the workspace's name, details and logo, and its own people's names, photos and details. It is offered only for organisation keys, never to a connected app. People actions use the existing `team:read` and `team:manage`.

An org key cannot edit a person who is also in another organisation, because a name or photo shows everywhere. Only the owner's key can edit the owner or move ownership.

## Channels

| | Superadmin and operator | Org admin |
| --- | --- | --- |
| CLI | `ac-admin action list`<br>`ac-admin action show NAME`<br>`ac-admin action run NAME '{json}' [--set k=v] [--file image_base64=logo.png] [--apply --reason '...']` | `sx admin list`<br>`sx admin show NAME`<br>`sx admin run NAME '{json}' [--set k=v] [--file ...] [--apply --reason '...']` |
| MCP | `ac-admin mcp`. Each action is a tool named `sx_<area>__<verb>`, built from the server's catalog, so a new action needs no new ac-admin. | The Sales X-Ray MCP (`https://mcp.salesxray.in/v1/mcp`) with the org key. Tools are named `admin_<area>_<verb>`. |
| REST | `GET /v1/platform/actions`<br>`POST /v1/platform/actions/NAME` (Admin host) | `GET /v1/api/admin/actions`<br>`POST /v1/api/admin/actions/NAME` (API host) |

The POST body is `{"input": {...}, "apply": false, "reason": "...", "request_id": "...", "snapshot_reference": null}`. A refusal comes back as `{"error": {"code", "message"}}` with the HTTP status.

## Examples

```bash
export AC_ADMIN_KEY=...   # a staff key made in Admin > Integrations > Staff keys, never typed on a command line
ac-admin action run org.list '{"query": "estate"}'
ac-admin action run people.list '{"tenant_id": "<org>"}'
ac-admin action run people.set_role '{"tenant_id": "<org>", "person_id": "<person>", "role": "manager"}'              # dry run
ac-admin action run people.set_role '{"tenant_id": "<org>", "person_id": "<person>", "role": "manager"}' --apply --reason "owner asked on WhatsApp"
ac-admin action run admin.undo '{"run_id": "<run_id from the answer>"}' --apply --reason "wrong person"
ac-admin action run org.set_logo '{"tenant_id": "<org>"}' --file image_base64=logo.png --apply --reason "client sent new logo"
ac-admin action run person.set_photo '{"person_id": "<person>"}' --file image_base64=photo.jpg --apply --reason "asked by Ketan"
ac-admin action run people.add_owner '{"tenant_id": "<org>", "person_id": "<person>"}' --apply --reason "owner asked in chat"   # one more owner; nobody loses anything
ac-admin action run people.owner_step_down '{"tenant_id": "<org>", "person_id": "<person>"}' --apply --reason "owner asked in chat"   # refused for the last owner
ac-admin action run people.merge '{"keep_person_id": "<keep>", "merge_person_id": "<duplicate>"}'   # dry run: what moves
ac-admin action run people.merge '{"keep_person_id": "<keep>", "merge_person_id": "<duplicate>"}' --apply --reason "one person, two accounts" --snapshot-reference "<snapshot>"
ac-admin action run people.link_email '{"person_id": "<person>", "email": "work@company.example"}' --apply --reason "confirmed with the person"
ac-admin action run people.view_as '{"tenant_id": "<org>", "person_id": "<person>"}'   # owner only, audited
ac-admin action run calls.set_short_calls '{"tenant_id": "<org>", "short_calls": "hold"}' --apply --reason "no report under a minute"   # report (default) or hold
```

`people.merge` (superadmin) moves the duplicate's memberships, leads, tasks, meetings,
call recordings, routing-rule targets, sign-ins and password to the kept person. The
duplicate's email becomes the kept person's second sign-in, and the duplicate is suspended
in `person_merges` and signed out. Staging and production always need a
snapshot reference. `admin.undo {"run_id"}` puts everything back except the ended
sessions.

## Adding an action

1. Write a handler in the right module, or a new one imported by `admin_actions/__init__.py`. Use the app's own service wherever one exists.
2. Return `Outcome(before, after, summary, undo={"action": ..., "input": ...})`, or set `undo_note` to say why there is no undo.
3. Do not cause side effects outside the database (files, e-mail sends, provider calls) unless `ctx.apply` is true.
4. Choose the lowest safe tier. Give `org_scope` only when an org admin may do it in the app.
5. Set `covers=` to the action ids in `docs/ops/admin-coverage.json` that it closes, then run `PYTHONPATH=packages/python python scripts/admin-coverage.py`.
6. Add a case to the integration test: dry run, apply, audit row, undo.
