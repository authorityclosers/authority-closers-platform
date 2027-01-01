"use client";

import { useEffect } from "react";

import { readPendingInvites } from "../organisation/organisation-api";
import { usePerson } from "../use-person";
import { WELCOME_PATH } from "../welcome/setup-state";
import { DoorAccount } from "./account";
import { Door, DoorBrand, DoorMain, PLOT } from "./door";

/** Signed in, and no place to work in; or the server did not say. */
export function NoCompany({
  main,
  empty,
  onRetry,
}: {
  main: boolean;
  empty: boolean;
  onRetry: () => void;
}) {
  const person = usePerson();
  // A team waits for them: its invitation is the page (welcome/).
  useEffect(() => {
    if (!empty || !main) return;
    const read = new AbortController();
    readPendingInvites(read.signal).then(
      (invites) => {
        if (!read.signal.aborted && invites?.length)
          window.location.replace(WELCOME_PATH);
      },
      () => {
        // Unread: the page stands as it is.
      },
    );
    return () => read.abort();
  }, [empty, main]);
  return (
    <Door
      screen={empty ? "none" : "no-answer"}
      main={main}
      picture={PLOT}
      left={main ? <DoorBrand /> : null}
      right={main ? <DoorAccount person={person} /> : null}
      title={empty ? "No company here yet" : "No connection"}
    >
      {empty && main ? (
        <DoorMain
          data-sx-feature="no_company_main_set_up"
          onClick={() => window.location.assign(WELCOME_PATH)}
        >
          Set up my business
        </DoorMain>
      ) : (
        <DoorMain
          data-sx-feature="standalone_studio_main_try_again"
          onClick={onRetry}
        >
          Try again
        </DoorMain>
      )}
    </Door>
  );
}
