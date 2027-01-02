"""Print aggregate workspace counts from one read-only PostgreSQL snapshot.

Run in the configured application environment with a read-only database role.
No command-line credentials, row details or exception text are printed.
Exit 2 means review is required. Exit 1 means the check could not complete.
"""

import json
import os
import sys
from uuid import UUID

from sqlalchemy import bindparam, create_engine, text
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.pool import NullPool

from ac_platform.tenancy.roles import ORG_ROLES

# Never return rows by workspace or person, even on a failed preflight.
_COUNTS = text("""
WITH people AS (
    SELECT p.id, p.status FROM persons p
    WHERE NOT EXISTS (
        SELECT 1 FROM conversation_processing_principals service WHERE service.person_id = p.id
    )
), active_members AS (
    SELECT m.tenant_id, m.person_id, m.role
    FROM memberships m JOIN persons p ON p.id = m.person_id
    WHERE m.status = 'active' AND m.ended_at IS NULL AND p.status = 'active'
), company_counts AS (
    SELECT m.person_id, COUNT(DISTINCT m.tenant_id) AS n
    FROM active_members m
    JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active'
    JOIN organisations o ON o.tenant_id = t.id
    WHERE m.tenant_id NOT IN (:personal, :operations) AND m.role IN :roles
    GROUP BY m.person_id
), calls AS (
    SELECT tenant_id, person_id FROM conversation_recordings
        WHERE state NOT IN ('deleting', 'deleted')
    UNION ALL SELECT tenant_id, person_id FROM conversation_guest_submissions
    UNION ALL SELECT tenant_id, person_id FROM app_call_uploads
    UNION ALL SELECT tenant_id, person_id FROM call_objects
), personal_data AS (
    SELECT person_id FROM calls WHERE tenant_id = :personal
    UNION SELECT owner_person_id FROM lead_desk_leads WHERE tenant_id = :personal
    UNION SELECT created_by_person_id FROM lead_desk_leads WHERE tenant_id = :personal
    UNION SELECT COALESCE(u.person_id, c.person_id)
        FROM conversation_acquisition_usage u
        LEFT JOIN conversation_visitor_claims c
          ON c.tenant_id = u.tenant_id AND c.visitor_id = u.visitor_id
        WHERE u.tenant_id = :personal
    UNION SELECT owner_person_id FROM conversation_prospects WHERE tenant_id = :personal
    UNION SELECT created_by_person_id FROM conversation_prospects WHERE tenant_id = :personal
    UNION SELECT person_id FROM sales_xray_ask_dipak_conversations WHERE tenant_id = :personal
    UNION SELECT person_id FROM practice_attempts WHERE tenant_id = :personal
    UNION SELECT connected_by_person_id FROM lead_desk_google_connections
        WHERE tenant_id = :personal
), has_activity AS (
    SELECT tenant_id FROM lead_desk_leads
    UNION SELECT tenant_id FROM calls
    UNION SELECT tenant_id FROM active_members
        GROUP BY tenant_id HAVING COUNT(DISTINCT person_id) > 1
), workspaces AS (
    SELECT t.id, t.status, o.tenant_id IS NOT NULL AS registered,
           t.id IN (:personal, :operations) AS reserved,
           t.status = 'active' AND o.tenant_id IS NULL AND a.tenant_id IS NOT NULL AS needs_review
    FROM tenants t
    LEFT JOIN organisations o ON o.tenant_id = t.id
    LEFT JOIN has_activity a ON a.tenant_id = t.id
)
SELECT
    (SELECT COUNT(*) FROM workspaces WHERE id = :personal) AS personal_workspaces,
    (SELECT COUNT(*) FROM workspaces WHERE id = :operations) AS operations_workspaces,
    (SELECT COUNT(*) FROM workspaces WHERE registered AND NOT reserved) AS company_workspaces,
    (SELECT COUNT(*) FROM workspaces WHERE NOT registered AND NOT reserved) AS other_workspaces,
    (SELECT COUNT(*) FROM workspaces WHERE registered AND reserved) AS reserved_organisations,
    (SELECT COUNT(*) FROM workspaces WHERE needs_review) AS active_unregistered_with_activity,
    (SELECT COUNT(*) FROM workspaces WHERE needs_review AND reserved) AS reserved_with_activity,
    (SELECT COUNT(*) FROM workspaces WHERE needs_review AND NOT reserved) AS other_with_activity,
    COUNT(*) FILTER (WHERE c.n IS NULL) AS active_people_without_company,
    COUNT(*) FILTER (WHERE c.n = 1) AS active_people_with_one_company,
    COUNT(*) FILTER (WHERE c.n > 1) AS active_people_with_several_companies,
    (SELECT COUNT(*) FROM people p JOIN personal_data d ON d.person_id = p.id)
        AS people_with_personal_data
FROM people p LEFT JOIN company_counts c ON c.person_id = p.id
WHERE p.status = 'active'
""").bindparams(bindparam("roles", expanding=True))


def counts(connection: Connection, personal: UUID, operations: UUID) -> dict[str, int]:
    if personal == operations:
        raise ValueError("Expected distinct reserved workspaces.")
    row = (
        connection.execute(
            _COUNTS, {"personal": str(personal), "operations": str(operations), "roles": ORG_ROLES}
        )
        .mappings()
        .one()
    )
    return {key: int(value) for key, value in row.items()}


def report(values: dict[str, int]) -> int:
    print(json.dumps(values, sort_keys=True))
    if (
        values["personal_workspaces"] != 1
        or values["operations_workspaces"] != 1
        or values["reserved_organisations"]
        or values["active_unregistered_with_activity"]
    ):
        print("Do not switch on. Review the workspace counts first.", file=sys.stderr)
        return 2
    return 0


def main() -> int:
    try:
        url = make_url(os.environ["AC_DATABASE_URL"])
        if url.get_backend_name() != "postgresql":
            raise ValueError
        personal = UUID(os.environ["AC_PUBLIC_LEARNER_TENANT_ID"])
        operations = UUID(os.environ["AC_OPERATIONS_TENANT_ID"])
        engine = create_engine(
            url.set(drivername="postgresql+psycopg"), hide_parameters=True, poolclass=NullPool
        )
        with engine.begin() as db:
            db.exec_driver_sql("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            db.exec_driver_sql("SET LOCAL statement_timeout = '60s'")
            db.exec_driver_sql("SET LOCAL lock_timeout = '2s'")
            result = counts(db, personal, operations)
        return report(result)
    except Exception:
        print("Do not switch on. Workspace count unavailable.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
