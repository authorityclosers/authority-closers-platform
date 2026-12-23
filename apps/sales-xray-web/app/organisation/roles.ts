/**
 * Organisation roles (Roles B, 25 Oct 2026; the server's tenancy/roles.py): their names
 * and one line on what each may do, for Members, a person's page and invitations.
 * Sellers keep the stored value "member".
 */
import { ORG_ROLES, type OrgRole } from "./organisation-api";
// A copy of the server's map (tenancy/roles.py CAPABILITIES); a Python test fails when
// they differ (tests/unit/tenancy/test_roles.py).
import CAPABILITIES from "./role-capabilities.json";

export type Capability =
  | "org.manage"
  | "members.manage"
  | "billing.view"
  | "billing.pay"
  | "team.view"
  | "leads.manage"
  | "leads.delete"
  | "leads.work";

const MAP: Record<string, readonly string[]> = CAPABILITIES;

/** Whether a member with this role may do this; unknown roles may do nothing. */
export function can(
  role: string | null | undefined,
  capability: Capability,
): boolean {
  return (
    typeof role === "string" &&
    Object.prototype.hasOwnProperty.call(MAP, role) &&
    MAP[role].includes(capability)
  );
}

export const ROLE_LABEL: Record<OrgRole, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Sales manager",
  member: "Seller",
  viewer: "Viewer",
  finance: "Finance",
};

export const ROLE_HINT: Record<OrgRole, string> = {
  owner: "Everything, including passing ownership on.",
  admin:
    "Runs the workspace: settings, apps, leads, and people up to Sales manager.",
  manager:
    "Sees the whole team's leads, calls and reports, gives out leads, coaches. No billing, settings or deleting.",
  member: "Works their own leads, calls and tasks. Sees nobody else's.",
  viewer: "Sees the team's work and changes nothing.",
  finance: "Pays and sees invoices. No leads or calls.",
};

/** A role's name; an unknown one reads as Seller, as members did before. */
export const roleLabel = (role: string | null | undefined): string =>
  ORG_ROLES.includes(role as OrgRole)
    ? ROLE_LABEL[role as OrgRole]
    : ROLE_LABEL.member;

/**
 * The roles this member may invite, give, take away or remove: the server's
 * rule (tenancy/roles.py roles_managed_by). The owner manages every role but
 * owner. Anyone else who manages members manages only roles whose powers are
 * a strict part of their own: an admin gives Sales manager, Seller and
 * Viewer, but not Admin or Finance (those stay the owner's).
 */
export function rolesToGive(role: string | null | undefined): OrgRole[] {
  const assignable = ORG_ROLES.filter((item) => item !== "owner");
  if (role === "owner") return assignable;
  if (!can(role, "members.manage")) return [];
  const own = MAP[role as string];
  return assignable.filter(
    (item) =>
      MAP[item].length < own.length &&
      MAP[item].every((capability) => own.includes(capability)),
  );
}

/** Whether this member may invite, give, take away or remove that role. */
export const mayManage = (
  viewerRole: string | null | undefined,
  role: string | null | undefined,
): boolean => rolesToGive(viewerRole).includes(role as OrgRole);
