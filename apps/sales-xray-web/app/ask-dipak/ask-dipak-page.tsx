"use client";

/** Ask Dipak, /ask-dipak: the phone's middle tab (Dipak's spec, 13 Nov 2026). */

import { useEffect, useSyncExternalStore } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { identityOf } from "../calls-cache";
import { useKeptReady } from "../shell/kept-data";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { useWorkspaceAccess } from "../workspace-access";
import { AskDipakOutline, opensAskHome } from "./ask-dipak-outline";
import { AskDipakView } from "./ask-dipak-view";
import styles from "./ask-dipak.module.css";
import { COPY } from "./copy";
import { progressFor } from "./progress";

/**
 * The page's name for screen readers only: no big "Ask Dipak" title on the
 * page, the tab bar already says it (owner, 17 Nov 2026: page titles go).
 */
export function AskDipakName() {
  return <h1 className={styles.srOnly}>{COPY.title}</h1>;
}

function Signed({ personId }: { personId: string }) {
  useEffect(() => progressFor(personId), [personId]);
  return (
    <AcquisitionShell authenticated active="coaching" pageName={COPY.title}>
      <AskDipakName />
      <AskDipakView />
    </AcquisitionShell>
  );
}

const subscribeNothing = () => () => {};

export function AskDipakRoute() {
  const access = useWorkspaceAccess();
  // The server does not know which of its screens opens: the home, until here.
  const query = useSyncExternalStore(
    subscribeNothing,
    () => window.location.search,
    () => "",
  );
  const personId =
    access?.authenticated === true && access.status === "ready"
      ? (access.context?.personId ?? null)
      : null;
  // It opens with the last conversation and the pinned skills this device
  // keeps, so nothing pushes his topics down a moment later.
  const kept = useKeptReady(identityOf(access?.context));
  if (personId && kept) return <Signed personId={personId} />;
  const loading =
    personId !== null ||
    !access ||
    access.authenticated === null ||
    access.status === "loading";
  if (loading) return <AskDipakOutline home={opensAskHome(query)} />;
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      active="coaching"
      pageName={COPY.title}
    >
      <SignedOutWelcome
        title="Sign in to learn with Dipak"
        text="Dipak's questions and lessons, with your saved lessons and Next-call missions kept on your account."
      />
    </AcquisitionShell>
  );
}
