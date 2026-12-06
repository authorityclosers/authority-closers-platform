# Reveal session core (L3-02a)

This is the dormant model/service/test boundary approved by the worker brief's
6 December 22:30 steer. It closes no full roadmap row and enables no reveal in
the application. L3-01 integration, schema registration, protected endpoints
and field controls remain separate follow-ups.

`create_reveal` requires one tenant, person, authenticated login session, lead
and field (`phone` or `email`). Reason codes are `CALL_FOLLOW_UP`, `CONTACT_CHECK`
or `CUSTOMER_REQUEST`, never free text. The default and maximum are 15 minutes;
shorter integer durations down to one minute are accepted. Creation returns
only identifiers, the reason and timestamps, never a contact value.

`require_reveal` accepts the lease ID and exact same scope, and only the
`detail` purpose. It denies at the exact expiry, before creation, after early
revoke, or for malformed stored bounds. Every call rereads canonical person,
tenant, login and membership state with a SQL column query, bypassing cached
ORM objects. The login must still select the same tenant. The lead must still
belong to that tenant and be outside the Bin and internal tests.

An explicit server `permission` adapter is mandatory at both create and use.
It must execute the integrated L3-01 policy against fresh DB facts, including
record ownership, field and reveal entitlement. Its missing/default value
denies. Never bind it to browser booleans, cached role facts or a grant alone.
The lease adds no action, export, AI, collection or support privilege. The core
does not implement an alternative role or record policy.

Creation and each successful use append value-free receipts. Early revoke
appends a unique `REVOKED` receipt; repeating it adds nothing. There is no
update/delete service. All operations use the caller's transaction; creation
uses a savepoint so a failed receipt cannot leave a usable lease. A successful
read must commit its receipt before the HTTP response is delivered. An audit
error must deny the read. PostgreSQL row locks serialize use and revoke. Do
not cache the authorization result across transactions or requests.

Revoke requires the exact stored actor/session/record/field tuple. An endpoint
must authenticate the actor and enforce origin/CSRF checks before invoking it.
It may revoke after field permission is lost; logout independently prevents
any use. No broader admin-revoke endpoint is part of this boundary.

## Schema integration hold

The core tables have isolated SQLAlchemy metadata so importing the dormant
module does not alter the held application model registry. #735 currently
owns `db/models.py` and `test_model_registry.py`. Existing migration tests compare
the whole registry with migrated PostgreSQL. Therefore activating migration
0175 without those owned files would break the schema contract.

The prepared additive migration is under `evidence/L3-02a/schema`, outside the
live Alembic path. At the coordinated follow-up: rebase on current main, set
0175's parent to its head, copy/import these two table definitions into
`model_metadata()` (resolving canonical foreign keys), extend the registry test,
and move the migration into the live versions directory. Prove upgrade,
empty downgrade/re-upgrade, populated downgrade refusal, table parity and
two-connection use/revoke behavior in disposable PostgreSQL. No production
migration or schema change is authorized by this PR.

Then wire the permission adapter and protected detail projection in the same
request transaction. Use `Cache-Control: no-store, private`, disallow shared
response caching, keep lease IDs and values out of reusable browser storage,
clear displayed values on expiry/revoke/logout/tenant change, and revalidate
on focus/resume. Exports must use their own policy without accepting a reveal
lease. Add actual endpoint and 360/390/1440 light/dark UI proof at that boundary.
