"use client";

import { useState } from "react";

import { readCanonicalSession } from "../account-auth-client";
import { SIGN_OUT_ERROR, useSalesXraySignOut } from "../account-navigation";
import { readAccountProfile } from "../account-profile-client";
import {
  Door,
  DoorMain,
  DoorPerson,
  DoorQuiet,
  SHOP,
  type DoorPersonFacts,
} from "../door/door";
import { readSalesXrayWorkspaces } from "../sales-xray-workspaces";

export type AccountHere = Readonly<{
  person: DoorPersonFacts | null;
  /** The company this session works in. */
  company: string | null;
}>;

/** Who is signed in here. Rejects when nobody is, or the server can't say. */
export async function readAccountHere(
  signal: AbortSignal,
): Promise<AccountHere> {
  await readCanonicalSession(signal);
  // Without these two the page still says that somebody is signed in.
  const [profile, places] = await Promise.all([
    readAccountProfile(signal).catch(() => null),
    readSalesXrayWorkspaces(signal).catch(() => null),
  ]);
  const place = places?.workspaces.find(
    (item) => item.tenant_id === places.selected_tenant_id,
  );
  return {
    person: profile
      ? {
          name: profile.name,
          email: profile.email,
          photoUrl: profile.photo_url,
        }
      : null,
    company: place?.kind === "organisation" ? place.name : null,
  };
}

/** The sign-in page again, with the same page after it. */
export const signInAgain = () => `/login${window.location.search}`;

/** What a sign-out that failed says on these pages. */
export const signOutFault = (error: string) =>
  error === SIGN_OUT_ERROR ? "Sign-out did not work. Try again." : error;

/** The sign-in page opened on purpose by somebody who is signed in. */
export function SignedIn({
  here: { person, company },
  onOpen,
}: {
  here: AccountHere;
  onOpen: () => void;
}) {
  const { signOut, signingOut, error } = useSalesXraySignOut(signInAgain);
  const [opening, setOpening] = useState(false);
  return (
    <Door
      screen="signed-in"
      main
      picture={{ ...SHOP, name: company ?? SHOP.name }}
      title="You’re signed in"
      fault={signOutFault(error)}
    >
      {person ? <DoorPerson {...person} /> : null}
      <DoorMain
        data-sx-feature="signed_in_main_open"
        busy={opening}
        disabled={signingOut}
        onClick={() => {
          setOpening(true);
          onOpen();
        }}
      >
        Open {company ?? "Sales XRay"}
      </DoorMain>
      <DoorQuiet
        data-sx-feature="signed_in_other_account"
        aria-busy={signingOut || undefined}
        disabled={signingOut || opening}
        onClick={() => void signOut()}
      >
        {signingOut ? "Signing out" : "Use another account"}
      </DoorQuiet>
    </Door>
  );
}
