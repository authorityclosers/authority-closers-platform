"use client";

import { useState } from "react";

import { useSalesXraySignOut } from "../account-navigation";
import { signOutFault } from "../login/signed-in";
import { openSettings } from "../settings-open";
import { Avatar } from "../ui/kit";
import {
  DoorPlate,
  DoorPlateLink,
  DoorSheet,
  type DoorPersonFacts,
} from "./door";
import styles from "./place.module.css";

/**
 * The person's own face in the bar, and behind it the two things that belong
 * to an account: another one, and its end. On a page inside the app's frame
 * Settings open in place; elsewhere the page about deletion does.
 */
export function DoorAccount({
  person,
  inApp = false,
}: {
  person: DoorPersonFacts | null;
  inApp?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { signOut, signingOut, error } = useSalesXraySignOut(() => "/login");
  const name = person?.name?.trim() || person?.email || "Your account";
  return (
    <>
      <button
        data-sx-feature="door_account_open"
        type="button"
        className={styles.face}
        aria-label={name === "Your account" ? name : `${name}, account`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Avatar name={name} photoUrl={person?.photoUrl} size={40} />
      </button>
      <DoorSheet
        data-sx-feature="door_account_sheet"
        open={open}
        onClose={() => setOpen(false)}
        title={name}
      >
        {person?.email && person.email !== name ? <p>{person.email}</p> : null}
        {error ? (
          <p role="alert" data-fault="">
            {signOutFault(error)}
          </p>
        ) : null}
        <DoorPlate
          data-sx-feature="door_account_other_account"
          busy={signingOut}
          onClick={() => void signOut()}
        >
          Use another account
        </DoorPlate>
        {inApp ? (
          <DoorPlate
            data-sx-feature="door_account_delete_account"
            onClick={() => {
              setOpen(false);
              openSettings("security");
            }}
          >
            Delete account
          </DoorPlate>
        ) : (
          <DoorPlateLink
            data-sx-feature="door_account_delete_account"
            href="/data-deletion"
          >
            Delete account
          </DoorPlateLink>
        )}
      </DoorSheet>
    </>
  );
}
