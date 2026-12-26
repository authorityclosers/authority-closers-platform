"use client";

import { UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { firstNameOf } from "../profile-first-name";
import { profileDetails } from "../settings/profile-details-client";
import { accountInitials } from "../shell/account-initials";
import { useShellProfile } from "../shell/profile-store";
import { AccountAvatarImage } from "../speaker-avatar";
import { useLoadDeadline } from "../ui/didnt-load";
import { useWorkspaceAccess } from "../workspace-access";
import { greetingFor, useGreetingHour } from "./dashboard-greeting";
import { helloLine } from "./hello-line";
import styles from "./home-hello.module.css";

export { helloLine };

/**
 * Home on a computer opens with you (owner, 10 Dec 2026: the role, photo and
 * company asked at the first login must show): your face, "Good morning,
 * Asha", and your role in this business. Phones keep their Home as it is:
 * the row is hidden below 900 px. Its line box stands from the first paint,
 * so nothing moves when the profile arrives.
 */
export function HomeHello({
  children,
}: {
  /** What the owner is asked today, in the room beside the greeting. */
  children?: ReactNode;
}) {
  const access = useWorkspaceAccess();
  const signedIn = access?.authenticated === true;
  const profile = useShellProfile(signedIn, signedIn, true);
  const hour = useGreetingHour();
  // No name after a while: the greeting stands without it, never a grey bar
  // for ever.
  const nameless = useLoadDeadline(signedIn && !profile);
  const workspace = access?.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  );
  if (!signedIn) return null;
  const name = firstNameOf(profile?.name);
  const details = profile ? profileDetails(profile) : null;
  const line = helloLine(
    details?.title ?? null,
    workspace?.kind === "organisation" ? workspace.name : null,
    workspace?.role ?? null,
  );
  return (
    <div className={styles.hello} data-home-hello="">
      <span className={styles.face} aria-hidden="true">
        {profile ? (
          <AccountAvatarImage key={profile.email} photoUrl={profile.photo_url}>
            {accountInitials(profile.name?.trim() || null, profile.email) || (
              <UserRound size={22} />
            )}
          </AccountAvatarImage>
        ) : nameless ? (
          <UserRound size={22} />
        ) : null}
      </span>
      <span className={styles.words}>
        {profile || nameless ? (
          <>
            <p className={styles.title}>
              {greetingFor(hour)}
              {name ? `, ${name}` : ""}
            </p>
            <p className={styles.line}>{line ?? " "}</p>
          </>
        ) : (
          <>
            <p className={styles.title}>
              <i className={styles.placeholder} aria-hidden="true" />
            </p>
            <p className={styles.line}>{" "}</p>
          </>
        )}
      </span>
      {children ? <div className={styles.beside}>{children}</div> : null}
    </div>
  );
}
