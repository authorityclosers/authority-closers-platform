// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import {
  Check,
  Copy,
  Eye,
  Link2,
  Mail,
  MessageCircle,
  ShieldCheck,
  UserRound,
  UsersRound,
  WalletCards,
} from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState } from "react";

import { Drawer, DrawerFooter, DrawerSection } from "../ds/drawer";
import { PRIMARY } from "../ds/page-kit";
import kit from "../ds/page-kit.module.css";
import { notify } from "../notice-center";
import {
  addMember,
  noOrganisationSelected,
  OrgApiError,
  type OrgRole,
} from "../organisation/organisation-api";
import {
  inviteAddresses,
  invitationHref,
  inviteResultId,
  roleWords,
  teamRoleLabel,
} from "./team-roles";
import styles from "./team.module.css";

const roleIcons = {
  owner: ShieldCheck,
  admin: ShieldCheck,
  manager: UsersRound,
  member: UserRound,
  viewer: Eye,
  finance: WalletCards,
};

export async function copyInvitation(id: string) {
  try {
    await navigator.clipboard.writeText(
      new URL(invitationHref(id), window.location.origin).href,
    );
    notify({
      id: "team-invitation-copy",
      tone: "success",
      title: "Invitation link copied",
    });
  } catch {
    notify({
      id: "team-invitation-copy",
      tone: "error",
      title: "Could not copy the invitation link",
    });
  }
}

export function RoleWords({ role }: { role: OrgRole }) {
  return (
    <dl className={styles.roleWords}>
      {roleWords[role].map((value, index) => (
        <div key={index}>
          <dt>{["Sees", "Can do", "Won’t see"][index]}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function InvitePeople({
  open,
  roles,
  preselected,
  blocked,
  onClose,
  onChanged,
  onMissing,
}: {
  open: boolean;
  roles: readonly OrgRole[];
  preselected?: OrgRole;
  blocked: string | null;
  onClose: () => void;
  onChanged: () => void;
  onMissing: () => void;
}) {
  const initialRole =
    preselected ?? (roles.includes("member") ? "member" : roles[0]);
  const [role, setRole] = useState(initialRole);
  const [step, setStep] = useState<"role" | "email">(
    preselected ? "email" : "role",
  );
  const [emails, setEmails] = useState("");
  const [issue, setIssue] = useState("");
  const [created, setCreated] = useState<
    { email: string; id: string | null }[]
  >([]);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRole(initialRole);
      setStep(preselected ? "email" : "role");
      setEmails("");
      setIssue("");
      setCreated([]);
    }
  }
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const fieldId = useId();
  const roleChoice = roles.includes(role) ? role : roles[0];
  const done = created.length > 0 && !emails.trim();

  const send = async () => {
    if (busy.current || blocked || !roleChoice) return;
    const { addresses, invalid } = inviteAddresses(emails);
    if (invalid.length || !addresses.length) {
      setIssue(
        invalid.length
          ? `Check these email addresses: ${invalid.join(", ")}`
          : "Enter at least one email address.",
      );
      return;
    }
    busy.current = true;
    setSending(true);
    setIssue("");
    const sent: { email: string; id: string | null }[] = [];
    const failed: string[] = [];
    let failure = "";
    try {
      for (const [index, email] of addresses.entries()) {
        try {
          const response = await addMember(email, roleChoice);
          sent.push({ email, id: inviteResultId(response) });
        } catch (error) {
          if (noOrganisationSelected(error)) {
            onMissing();
            failed.push(...addresses.slice(index));
            break;
          }
          failed.push(email);
          failure ||=
            error instanceof OrgApiError
              ? error.message
              : "Check your connection and try again.";
        }
      }
      if (sent.length) {
        setCreated((previous) => [...previous, ...sent]);
        onChanged();
      }
      setEmails(failed.join("\n"));
      if (failed.length)
        setIssue(failure || "Switch back to the company before trying again.");
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <Drawer
      open={open}
      title="Invite people"
      icon={<UsersRound size={20} aria-hidden="true" />}
      onClose={() => {
        if (!busy.current) onClose();
      }}
      footer={
        <DrawerFooter
          status={
            issue ||
            (created.length
              ? `${created.length} ${created.length === 1 ? "request" : "requests"} sent.`
              : null)
          }
          tone={issue ? "error" : "info"}
        >
          {step === "email" && !done ? (
            <button
              type="button"
              className={kit.button}
              disabled={sending}
              onClick={() => setStep("role")}
            >
              Back
            </button>
          ) : null}
          <button
            type="button"
            className={kit.primary}
            {...PRIMARY}
            disabled={sending || (!done && Boolean(blocked))}
            onClick={
              done
                ? onClose
                : step === "role"
                  ? () => setStep("email")
                  : () => void send()
            }
          >
            {done
              ? "Done"
              : step === "role"
                ? "Choose email addresses"
                : sending
                  ? "Sending…"
                  : "Send invitations"}
          </button>
        </DrawerFooter>
      }
    >
      {blocked && !done ? (
        <DrawerSection title="Seats" help={blocked}>
          <Link href="/settings/plan" className={kit.button}>
            See seats
          </Link>
        </DrawerSection>
      ) : null}
      {step === "role" ? (
        <DrawerSection title="Who are you adding?">
          <div
            className={styles.roleTiles}
            role="radiogroup"
            aria-label="Role for the new people"
          >
            {roles.map((value) => {
              const Icon = roleIcons[value];
              return (
                <label
                  key={value}
                  className={styles.roleTile}
                  data-on={roleChoice === value ? "" : undefined}
                >
                  <input
                    type="radio"
                    name={fieldId}
                    checked={value === roleChoice}
                    onChange={() => setRole(value)}
                  />
                  <span className={styles.roleIcon}>
                    <Icon size={18} aria-hidden="true" />
                  </span>
                  <b>{teamRoleLabel(value)}</b>
                  {value === roleChoice ? (
                    <Check size={16} aria-hidden="true" />
                  ) : null}
                </label>
              );
            })}
          </div>
          {roleChoice ? <RoleWords role={roleChoice} /> : null}
        </DrawerSection>
      ) : !done ? (
        <DrawerSection
          title="How do they join?"
          help="They get an email and join by signing in with the invited address."
        >
          <div className={styles.channel}>
            <Mail size={17} aria-hidden="true" /> Email ·{" "}
            {teamRoleLabel(roleChoice)}
          </div>
          <label className={styles.field} htmlFor={fieldId}>
            Email addresses
          </label>
          <textarea
            id={fieldId}
            rows={4}
            className={styles.input}
            value={emails}
            disabled={sending}
            aria-invalid={Boolean(issue)}
            onChange={(event) => {
              setEmails(event.target.value);
              setIssue("");
            }}
            placeholder="Paste emails separated by commas or new lines"
          />
        </DrawerSection>
      ) : null}
      {created.length ? (
        <DrawerSection
          title="Sent"
          help="Share the same invitation link if someone needs it."
        >
          <ul className={styles.inviteResults}>
            {created.map(({ email, id }) => {
              const link = id
                ? new URL(invitationHref(id), window.location.origin).href
                : null;
              return (
                <li key={email}>
                  <span>{email}</span>
                  {id && link ? (
                    <span className={styles.tools}>
                      <button
                        type="button"
                        className={kit.button}
                        onClick={() => void copyInvitation(id)}
                      >
                        <Copy size={14} aria-hidden="true" />
                        Copy link
                      </button>
                      <a
                        className={kit.button}
                        href={`sms:?body=${encodeURIComponent(link)}`}
                      >
                        <MessageCircle size={14} aria-hidden="true" />
                        SMS
                      </a>
                      <a
                        className={kit.button}
                        href={`https://wa.me/?text=${encodeURIComponent(link)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Link2 size={14} aria-hidden="true" />
                        WhatsApp
                      </a>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </DrawerSection>
      ) : null}
    </Drawer>
  );
}
