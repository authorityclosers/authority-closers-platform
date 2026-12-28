"use client";

import { useState } from "react";

import { DoorAccount } from "./door/account";
import {
  Door,
  DoorMain,
  DoorPlate,
  DoorSplit,
  SHOP,
  type PlaceState,
} from "./door/door";
import { WhereToWork } from "./door/where-to-work";
import { signOutFault } from "./login/signed-in";
import { useSalesXraySignOut } from "./account-navigation";
import { openPlace, placeFault } from "./sales-xray-workspaces";
import { usePerson } from "./use-person";
import { useWorkspaceAccess } from "./workspace-access";

const HOME = "/dashboard";

/**
 * The company this person works in has no Sales XRay (the server answers 403).
 * Says so by its name, and what still opens: their own calls, or another
 * company. Settings, with Delete account, stay one tap away on their face.
 */
export function WorkspaceNoAccess({ workspace }: { workspace: string | null }) {
  const access = useWorkspaceAccess();
  const person = usePerson();
  const { signOut, signingOut, error } = useSalesXraySignOut(() => "/login");
  const [choosing, setChoosing] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, PlaceState>>({});
  const open = (access?.workspaces ?? []).filter(
    (item) =>
      item.sales_xray_enabled && item.tenant_id !== access?.context?.tenantId,
  );
  const own = open.find((item) => item.kind === "personal");
  const companies = open.filter((item) => item.kind === "organisation");

  async function openHere(tenantId: string) {
    if (opening) return;
    setOpening(tenantId);
    setFailed({});
    try {
      await openPlace(tenantId);
      // A full load: every screen reads the place chosen here.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(HOME);
    } catch (problem) {
      setFailed({ [tenantId]: placeFault(problem) });
      setOpening(null);
    }
  }

  if (choosing)
    return (
      <WhereToWork
        main={false}
        places={open}
        person={person}
        opening={opening}
        failed={failed}
        features={{ pick: "workspace_no_access_place" }}
        onBack={() => {
          setFailed({});
          setChoosing(false);
        }}
        onPick={(tenantId) => void openHere(tenantId)}
      />
    );
  const another = (
    <DoorPlate
      data-sx-feature="workspace_no_access_main_switch_account"
      disabled={opening !== null}
      onClick={() => {
        setFailed({});
        setChoosing(true);
      }}
    >
      Another company
    </DoorPlate>
  );
  return (
    <Door
      screen="off"
      picture={{
        ...SHOP,
        stage: "chosen",
        name: workspace ?? "",
        off: true,
      }}
      right={<DoorAccount person={person} inApp />}
      title={
        workspace
          ? `Sales XRay is off at ${workspace}`
          : "Sales XRay is off here"
      }
      line="Its owner can switch it on."
      fault={
        own && failed[own.tenant_id] === "refused"
          ? "Your own calls did not open."
          : own && failed[own.tenant_id]
            ? "No connection. Try again."
            : signOutFault(error)
      }
    >
      {own ? (
        <>
          <DoorMain
            data-sx-feature="workspace_no_access_own_calls"
            busy={opening === own.tenant_id}
            onClick={() => void openHere(own.tenant_id)}
          >
            Open my own calls
          </DoorMain>
          {companies.length ? <DoorSplit>{another}</DoorSplit> : null}
        </>
      ) : companies.length ? (
        <DoorMain
          data-sx-feature="workspace_no_access_main_switch_account"
          onClick={() => setChoosing(true)}
        >
          Another company
        </DoorMain>
      ) : null}
      {/* Nothing else is open to this account: another one may be. */}
      {!own && !companies.length ? (
        <DoorMain
          data-sx-feature="workspace_no_access_other_account"
          busy={signingOut}
          onClick={() => void signOut()}
        >
          Use another account
        </DoorMain>
      ) : null}
    </Door>
  );
}
