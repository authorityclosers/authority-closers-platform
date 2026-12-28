"use client";

import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { useSalesXraySignOut } from "../../account-navigation";
import { requestWorkspace } from "../../call-ownership";
import { DoorAccount } from "../../door/account";
import {
  Door,
  DoorMain,
  DoorPerson,
  DoorPlate,
  DoorQuietLink,
  DoorSplit,
  PLOT,
  SHOP,
  type DoorPersonFacts,
} from "../../door/door";
import { InvitePage } from "../../door/invite";
import { signOutFault } from "../../login/signed-in";
import { profileDetails } from "../../settings/profile-details-client";
import {
  dropInvite,
  refreshInvites,
  useInvites,
} from "../../shell/invites-store";
import { useShellProfile } from "../../shell/profile-store";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { joinedWith } from "../../welcome/joined";
import { ABOUT_PATH, needsAbout } from "../../welcome/setup-state";
import { useWorkspaceAccess } from "../../workspace-access";
import {
  acceptInvite,
  OrgApiError,
  readInviteMembership,
  type PendingInvite,
} from "../organisation-api";
import { InvitesSkeleton } from "./invites-skeleton";

/** The company a page is about, and where this person's work there begins. */
type Company = Readonly<{
  tenantId: string;
  name: string;
  label: string;
  href: string;
}>;

/**
 * Invitations waiting for the signed-in person. The email links here with
 * its invite: then the page is that one invitation and nothing else. From the
 * menu it stands under the app's own bars.
 */
export function InvitesView({ inviteId }: { inviteId: string | null }) {
  const access = useWorkspaceAccess();
  const signedIn = access?.authenticated === true;
  const state = useInvites(signedIn);
  const profile = useShellProfile(signedIn);
  const { signOut, signingOut, error } = useSalesXraySignOut(
    () =>
      // Signed out, this address is the sign-in page and opens again after it.
      `${window.location.pathname}${window.location.search}`,
  );
  const [joining, setJoining] = useState<string | null>(null);
  const [fault, setFault] = useState("");
  // Accepted: the shell moves into it; if that move fails, open it from here.
  const [joined, setJoined] = useState<Company | null>(null);
  const keys = useRef(new Map<string, string>());
  // A link for an invitation that is no longer open, from someone already in
  // that organisation (it was withdrawn when they were added directly).
  const [already, setAlready] = useState<{
    tenantId: string;
    organisationName: string;
  } | null>();
  const inside = !inviteId;
  const person: DoorPersonFacts | null = profile
    ? {
        name: profile.name,
        email: profile.email,
        photoUrl: profile.photo_url,
      }
    : null;

  const join = async (invite: PendingInvite) => {
    if (joining) return;
    setJoining(invite.inviteId);
    setFault("");
    const key = keys.current.get(invite.inviteId) ?? crypto.randomUUID();
    keys.current.set(invite.inviteId, key);
    try {
      const accepted = await acceptInvite(invite.inviteId, key);
      const work = joinedWith(accepted.role);
      setJoined({
        tenantId: accepted.tenantId,
        name: invite.organisationName,
        ...work,
      });
      dropInvite(invite.inviteId);
      requestWorkspace(
        accepted.tenantId,
        // Their role and photo first, when they never said either.
        profile && needsAbout(profileDetails(profile)) ? ABOUT_PATH : work.href,
      );
    } catch (problem) {
      const refused = problem instanceof OrgApiError && problem.status < 500;
      if (problem instanceof OrgApiError && [404, 409].includes(problem.status))
        refreshInvites();
      setFault(
        refused
          ? problem.message
          : problem instanceof OrgApiError
            ? "That did not work. Try again."
            : "No connection. Try again.",
      );
    }
    setJoining(null);
  };

  const asked = inviteId
    ? (state.invites.find((invite) => invite.inviteId === inviteId) ?? null)
    : null;

  const stale =
    !!inviteId && !asked && !joined && signedIn && state.ready && state.live;
  useEffect(() => {
    if (!stale || !inviteId) return;
    const stop = new AbortController();
    void readInviteMembership(inviteId, stop.signal).then((found) => {
      if (!stop.signal.aborted) setAlready(found);
    });
    return () => stop.abort();
  }, [stale, inviteId]);

  const here = already
    ? access?.workspaces?.find((item) => item.tenant_id === already.tenantId)
    : undefined;
  const company: Company | null =
    joined ??
    (stale && already
      ? {
          tenantId: already.tenantId,
          name: already.organisationName,
          ...(here?.role
            ? joinedWith(here.role)
            : {
                label: `Open ${already.organisationName}`,
                href: "/dashboard",
              }),
        }
      : null);
  // The one this link is for is the page; without one, the newest is.
  const first = asked ?? (inviteId ? null : (newest(state.invites) ?? null));
  const others = state.invites.filter((invite) => invite !== first);
  const more = others.map((invite) => (
    <DoorSplit key={invite.inviteId}>
      <DoorPlate
        data-sx-feature="org_invites_join"
        busy={joining === invite.inviteId}
        disabled={joining !== null}
        onClick={() => void join(invite)}
      >
        Join {invite.organisationName}
      </DoorPlate>
    </DoorSplit>
  ));

  let body;
  if (access?.authenticated === false)
    body = (
      <SignedOutWelcome
        title="Your team is waiting"
        text="Use the email that got the invitation."
      />
    );
  else if (company)
    body = (
      <Door
        screen="in"
        inside={inside}
        picture={{ ...SHOP, name: company.name }}
        title={`You are in ${company.name}`}
      >
        <DoorMain
          data-sx-feature="org_invites_empty_open"
          onClick={() => requestWorkspace(company.tenantId, company.href)}
        >
          {company.label}
        </DoorMain>
      </Door>
    );
  else if (!signedIn || !state.ready || (stale && already === undefined))
    body = <InvitesSkeleton inside={inside} />;
  else if (!state.live)
    body = (
      <Door
        screen="not-here"
        inside={inside}
        picture={PLOT}
        title="Invitations aren’t available here yet"
      >
        <GoHome />
      </Door>
    );
  else if (first)
    body = (
      <InvitePage
        inside={inside}
        invite={first}
        joining={joining === first.inviteId}
        busy={joining !== null}
        fault={fault}
        right={<DoorAccount person={person} inApp />}
        feature="org_invites_join"
        onJoin={() => void join(first)}
      >
        {more}
        <DoorQuietLink data-sx-feature="org_invites_not_now" href="/dashboard">
          Not now
        </DoorQuietLink>
      </InvitePage>
    );
  else if (inviteId)
    body = (
      <Door
        screen="not-open"
        picture={{ ...PLOT, off: true }}
        title="This invitation won’t open"
        line="It is old, or it went to another email."
        fault={fault || signOutFault(error)}
      >
        {person ? <DoorPerson {...person} /> : null}
        <DoorMain
          data-sx-feature="org_invites_other_account"
          busy={signingOut}
          disabled={joining !== null}
          onClick={() => void signOut()}
        >
          Use another account
        </DoorMain>
        {more}
        <GoHome />
      </Door>
    );
  else
    body = (
      <Door
        screen="no-invites"
        inside
        picture={PLOT}
        title="No invitations"
        line={
          profile?.email
            ? `One sent to ${profile.email} shows here.`
            : undefined
        }
      >
        <GoHome />
      </Door>
    );

  return (
    <AcquisitionShell
      authenticated={signedIn}
      homeHref="/"
      active="organisation"
      mobileFit={false}
    >
      {body}
    </AcquisitionShell>
  );
}

const GoHome = () => (
  <DoorQuietLink
    data-sx-feature="org_invites_go_to_dashboard_open"
    href="/dashboard"
  >
    Go to Home
  </DoorQuietLink>
);

function newest(invites: readonly PendingInvite[]) {
  return [...invites].sort(
    (a, b) => Date.parse(b.invitedAt ?? "") - Date.parse(a.invitedAt ?? ""),
  )[0];
}

export { InvitesSkeleton };
