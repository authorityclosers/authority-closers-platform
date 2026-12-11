// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { ChevronLeft, Pencil, Share2 } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { CalmGrid, Card, Facts, PRIMARY, SectionHeader } from "../ds/page-kit";
import kit from "../ds/page-kit.module.css";
import { notify } from "../notice-center";
import type { OrgMember } from "../organisation/organisation-api";
import { PersonDisplayName } from "../organisation/people/person-display-name";
import { RoleWords } from "./invite-people";
import { teamRoleLabel } from "./team-roles";
import styles from "./person-frame.module.css";

export function DesktopPersonBack() {
  return (
    <Link className={styles.back} href="/settings/team">
      <ChevronLeft size={17} aria-hidden="true" />
      Team &amp; roles
    </Link>
  );
}

export function DesktopPersonIdentity({
  name,
  self,
  avatar,
  labels,
  calls,
  more,
}: {
  name: string;
  self: boolean;
  avatar: ReactNode;
  labels: ReactNode;
  calls?: ReactNode;
  more?: ReactNode;
}) {
  const share = async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("ui");
      if (navigator.share)
        await navigator.share({ title: name, url: url.href });
      else {
        await navigator.clipboard.writeText(url.href);
        notify({
          id: "person-profile-share",
          tone: "success",
          title: "Profile link copied",
        });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      notify({
        id: "person-profile-share",
        tone: "error",
        title: "Could not share the profile",
      });
    }
  };
  return (
    <header className={styles.profile} data-vshell-person="">
      <div className={styles.cover} aria-hidden="true" />
      <div className={styles.identity}>
        <div className={styles.avatar}>{avatar}</div>
        <div className={styles.who}>
          <h1>
            <PersonDisplayName name={name} />
          </h1>
          <div className={styles.labels}>{labels}</div>
        </div>
        <div className={styles.actions}>
          {self ? (
            <Link className={kit.primary} href="/settings/profile" {...PRIMARY}>
              <Pencil size={15} aria-hidden="true" />
              Edit profile
            </Link>
          ) : null}
          {calls}
          <button
            className={kit.button}
            type="button"
            onClick={() => void share()}
          >
            <Share2 size={16} aria-hidden="true" />
            Share
          </button>
          {more}
        </div>
      </div>
    </header>
  );
}

export function DesktopPersonBody({
  member,
  phone,
  onRole,
  children,
}: {
  member: OrgMember;
  phone?: ReactNode;
  onRole?: () => void;
  children: ReactNode;
}) {
  const rail = (
    <>
      <Card label="Contact">
        <SectionHeader title="Contact" />
        <Facts
          items={[
            [
              "Email",
              member.email ? (
                <a href={`mailto:${member.email}`}>{member.email}</a>
              ) : (
                "No email listed"
              ),
            ],
          ]}
        />
      </Card>
      {phone}
      <Card label="Role and access">
        <SectionHeader
          title="Role & access"
          note={teamRoleLabel(member.role)}
        />
        <details className={styles.visibility}>
          <summary>Who sees what</summary>
          <RoleWords role={member.role} />
        </details>
        {onRole ? (
          <button type="button" className={kit.button} onClick={onRole}>
            Change role
          </button>
        ) : null}
      </Card>
    </>
  );
  return (
    <div className={styles.body} data-vshell-person-body="">
      <CalmGrid rail={rail} railLabel="Contact and access">
        {children}
      </CalmGrid>
    </div>
  );
}
