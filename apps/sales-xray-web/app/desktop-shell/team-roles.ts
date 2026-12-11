// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import { UUID } from "../acquisition-client";
import type { OrgRole } from "../organisation/organisation-api";
import { can, roleLabel, type Capability } from "../organisation/roles";

export const teamRoleLabel = (role: OrgRole) =>
  role === "member" ? "Salesperson" : roleLabel(role);

export const roleWords: Record<OrgRole, readonly [string, string, string]> = {
  owner: [
    "The workspace, team activity and billing.",
    "Run the company and transfer ownership.",
    "Workspaces they do not belong to.",
  ],
  admin: [
    "Team leads, calls, settings and billing details.",
    "Run workspace settings and manage sales managers, salespeople and viewers.",
    "Payment and ownership controls.",
  ],
  manager: [
    "The team’s leads, calls and reports.",
    "Work and assign leads and manage the team’s lead rules.",
    "Billing and membership controls.",
  ],
  member: [
    "Their own leads, calls and tasks.",
    "Contact their leads, book follow-ups and review their calls.",
    "Other salespeople’s calls and leads or company billing.",
  ],
  viewer: [
    "The team’s work and reports.",
    "Read team activity and results.",
    "Editing and billing controls.",
  ],
  finance: [
    "Company billing, plans and usage.",
    "Manage billing and pay for the workspace.",
    "The team’s leads, calls and reports.",
  ],
};

const readableCapabilities: readonly [Capability, string][] = [
  ["team.view", "See team activity"],
  ["leads.work", "Work leads"],
  ["leads.manage", "Manage leads"],
  ["leads.delete", "Delete leads"],
  ["members.manage", "Manage people"],
  ["org.manage", "Change company settings"],
  ["billing.view", "See billing"],
  ["billing.pay", "Pay for the workspace"],
];

export const accessColumns = readableCapabilities.map(
  ([capability, label]) => ({
    capability,
    label,
    allows: (role: OrgRole) => can(role, capability),
  }),
);

export function inviteAddresses(text: string) {
  const addresses = [
    ...new Set(
      text
        .toLowerCase()
        .split(/[\s,;]+/u)
        .filter(Boolean),
    ),
  ];
  return {
    addresses,
    invalid: addresses.filter(
      (address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(address),
    ),
  };
}

export const invitationHref = (id: string) =>
  `/organisation/invites?invite_id=${encodeURIComponent(id)}`;

export function inviteResultId(answer: unknown) {
  if (!answer || typeof answer !== "object" || !("invite_id" in answer))
    return null;
  return typeof answer.invite_id === "string" && UUID.test(answer.invite_id)
    ? answer.invite_id
    : null;
}
