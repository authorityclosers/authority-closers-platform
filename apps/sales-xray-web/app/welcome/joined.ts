import { can } from "../organisation/roles";

/** What waits for someone who joined, in what their role may open. */
export function joinedWith(role: string): {
  label: string;
  href: string;
} {
  if (can(role, "leads.work"))
    return {
      label: "Open my leads",
      href: "/leads",
    };
  if (can(role, "team.view"))
    return {
      label: "See the team’s day",
      href: "/dashboard",
    };
  return {
    label: "Open Plan & billing",
    href: "/settings/plan",
  };
}
