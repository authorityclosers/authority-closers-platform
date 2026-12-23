"use client";

/**
 * The roles as plain choices, one line each on what the person sees and may do
 * (23 Dec 2026: "is there a Manager option?" It was one word in a closed
 * picker). The same list where someone is invited, where a role is changed and
 * under "Who can do what"; what it says is roles.ts, what it means is the
 * server's tenancy/roles.py.
 */
import {
  Check,
  Crown,
  Eye,
  Phone,
  ReceiptIndianRupee,
  ShieldCheck,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { controlChoiceValue } from "../ui/kit";
import { ORG_ROLES, type OrgRole } from "./organisation-api";
import styles from "./role-choices.module.css";
import { ROLE_HINT, ROLE_LABEL } from "./roles";

export const ROLE_ICON: Record<OrgRole, LucideIcon> = {
  owner: Crown,
  admin: ShieldCheck,
  manager: UsersRound,
  member: Phone,
  viewer: Eye,
  finance: ReceiptIndianRupee,
};

/** The one most people are first: a seller, then who leads them. */
const OFFERED: readonly OrgRole[] = [
  "member",
  "manager",
  "admin",
  "viewer",
  "finance",
];

function Words({ role }: { role: OrgRole }) {
  const Icon = ROLE_ICON[role];
  return (
    <>
      <span className={styles.icon} aria-hidden="true">
        <Icon size={18} strokeWidth={2.1} />
      </span>
      <span className={styles.words}>
        <strong>{ROLE_LABEL[role]}</strong>
        <small>{ROLE_HINT[role]}</small>
      </span>
    </>
  );
}

/** One role to pick; `current` is the role they have now (it can't be picked). */
export function RoleChoices({
  roles,
  value,
  current = null,
  label,
  disabled = false,
  feature,
  onChoose,
}: {
  roles: readonly OrgRole[];
  value: OrgRole | null;
  current?: OrgRole | null;
  label: string;
  disabled?: boolean;
  feature: string;
  onChoose: (role: OrgRole) => void;
}) {
  return (
    <div className={styles.list} role="group" aria-label={label}>
      {OFFERED.filter((role) => roles.includes(role)).map((role) => (
        <button
          data-sx-feature={feature}
          data-sx-kind="change"
          data-sx-value={controlChoiceValue(ORG_ROLES, role)}
          data-role={role}
          key={role}
          type="button"
          className={styles.choice}
          aria-pressed={role === value}
          disabled={disabled || role === current}
          onClick={() => onChoose(role)}
        >
          <Words role={role} />
          <span className={styles.mark} aria-hidden="true">
            {role === value ? <Check size={18} strokeWidth={2.6} /> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Every role and what it may do, to read. */
export function RoleGuide() {
  return (
    <ul className={styles.list} aria-label="Roles">
      {ORG_ROLES.map((role) => (
        <li key={role} className={styles.line}>
          <Words role={role} />
        </li>
      ))}
    </ul>
  );
}
