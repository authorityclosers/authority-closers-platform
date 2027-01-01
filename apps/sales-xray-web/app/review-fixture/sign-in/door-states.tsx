"use client";

/** The pages between a sign-in and the first day at work, one address each,
 *  with made-up people and companies. Nothing is read or sent. */

import { InvitePage } from "../../door/invite";
import { DoorAccount } from "../../door/account";
import { NoCompany } from "../../door/no-company";
import { WhereToWork, type PlaceLeads } from "../../door/where-to-work";
import type { PendingInvite } from "../../organisation/organisation-api";
import { InvitesView } from "../../organisation/invites/invites-view";
import { SignedIn } from "../../login/signed-in";
import type { SalesXrayWorkspace } from "../../sales-xray-workspaces";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../../workspace-access";
import { WorkspaceNoAccess } from "../../workspace-no-access";

const id = (at: number) =>
  `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`;
export const REVIEW_PERSON = {
  name: "Asha Example",
  email: "asha@fictional-homes.example",
};
const own: SalesXrayWorkspace = {
  tenant_id: id(3),
  kind: "personal",
  name: "Personal",
  role: null,
  sales_xray_enabled: true,
};
const company = (
  at: number,
  name: string,
  role: SalesXrayWorkspace["role"],
  on = true,
): SalesXrayWorkspace => ({
  tenant_id: id(at),
  kind: "organisation",
  name,
  role,
  sales_xray_enabled: on,
});
const FEW = [
  company(11, "Neelmoti Homes", "owner"),
  company(13, "Sagar Solar", "member"),
];
const MANY = [
  ...FEW,
  company(12, "Shree Neelmoti Homes and Developers, Kothrud", "admin"),
  company(15, "Kaveri Classes", "member"),
  company(16, "Sales Demo", "admin"),
  company(17, "Tara Clinics", "member"),
  company(18, "Test company", "owner"),
  company(19, "Aarav Finance", "finance"),
  company(20, "Zeal Interiors", "viewer"),
];
const LEADS: PlaceLeads = { [id(11)]: 383, [id(13)]: 64, [id(12)]: 118 };
const INVITE: PendingInvite = {
  inviteId: id(90),
  tenantId: id(11),
  organisationName: "Neelmoti Homes",
  role: "member",
  invitedAt: null,
  expiresAt: null,
};

export const DOOR_STATES = [
  ["signed-in", "Signed in already"],
  ["places", "Where to work: two"],
  ["places-many", "Where to work: many"],
  ["off", "Sales XRay is off"],
  ["invited", "An invitation"],
  ["invite-old", "An old invitation"],
  ["none", "No company"],
  ["no-answer", "No connection"],
] as const;
export type DoorStateName = (typeof DOOR_STATES)[number][0];

const nothing = () => {};

function access(
  selected: SalesXrayWorkspace,
  places: readonly SalesXrayWorkspace[],
): WorkspaceAccessValue {
  return {
    status: "ready",
    authenticated: true,
    context: {
      personId: id(1),
      sessionId: id(2),
      tenantId: selected.tenant_id,
    },
    workspaces: places,
    retry: nothing,
  };
}

export function DoorState({
  state,
  onGo,
}: {
  state: DoorStateName;
  /** A tap that would leave this page. */
  onGo: () => void;
}) {
  if (state === "signed-in")
    return (
      <SignedIn
        here={{ person: REVIEW_PERSON, company: "Neelmoti Homes" }}
        onOpen={onGo}
      />
    );
  if (state === "places" || state === "places-many") {
    const many = state === "places-many";
    return (
      <WhereToWork
        places={[...(many ? MANY : FEW), own]}
        leads={LEADS}
        selected={FEW[0].tenant_id}
        person={REVIEW_PERSON}
        invite={many ? null : { company: "Tara Clinics", onJoin: onGo }}
        features={{
          pick: "review_sign_in_place",
          join: "review_sign_in_place",
        }}
        onPick={onGo}
      />
    );
  }
  if (state === "off") {
    const off = company(11, "Neelmoti Homes", "member", false);
    return (
      <main>
        <WorkspaceAccessContext.Provider
          value={access(off, [off, FEW[1], own])}
        >
          <WorkspaceNoAccess workspace={off.name} />
        </WorkspaceAccessContext.Provider>
      </main>
    );
  }
  if (state === "invited")
    return (
      <InvitePage
        main
        invite={INVITE}
        joining={false}
        right={<DoorAccount person={REVIEW_PERSON} />}
        feature="review_sign_in_place"
        onJoin={onGo}
      />
    );
  if (state === "invite-old")
    return (
      <WorkspaceAccessContext.Provider value={access(own, [own])}>
        <InvitesView inviteId={id(99)} />
      </WorkspaceAccessContext.Provider>
    );
  return <NoCompany main empty={state === "none"} onRetry={nothing} />;
}
