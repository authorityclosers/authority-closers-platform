"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { AccountAuth } from "../account-auth";
import { readSignInResult } from "../account-auth-client";
import { DoorGround } from "../door/door-frame";
import { workedHere } from "../last-access";
import { pageAfterSignIn } from "../welcome/first-run";
import { mayOpenFirstRun, settleFreshSignIn } from "../welcome/setup-state";
import { readAccountHere, SignedIn, type AccountHere } from "./signed-in";

/** Return to a same-origin app path after sign-in; anything else goes home. */
export function safeNextPath(search: string): string {
  const next = new URLSearchParams(search).get("next");
  try {
    const url = new URL(next ?? "", window.location.origin);
    if (
      next?.startsWith("/") &&
      url.origin === window.location.origin &&
      !url.pathname.startsWith("//") &&
      !url.pathname.startsWith("/login")
    )
      return `${url.pathname}${url.search}${url.hash}`;
  } catch {}
  return "/dashboard";
}

const nothing = () => () => {};
/** Who is signed in is asked for this long, then the ways in stand here. */
const ASK_MS = 4000;

/** The sign-in page; /login/password opens it on the password form. */
export function LoginScreen({
  startWith = "email",
}: {
  startWith?: "email" | "password";
}) {
  // This device worked in the app a moment ago and nobody comes back from a
  // sign-in: somebody may be signed in still. Read once, for this visit.
  const [found] = useState(
    () => typeof window !== "undefined" && !readSignInResult() && workedHere(),
  );
  const maybe = useSyncExternalStore(
    nothing,
    () => found,
    () => false,
  );
  const [here, setHere] = useState<AccountHere | "out" | null>(null);
  useEffect(() => {
    if (!maybe) return;
    const asked = new AbortController();
    const timer = setTimeout(() => {
      asked.abort();
      setHere("out");
    }, ASK_MS);
    readAccountHere(asked.signal).then(
      (account) => {
        clearTimeout(timer);
        if (!asked.signal.aborted) setHere(account);
      },
      () => {
        clearTimeout(timer);
        if (!asked.signal.aborted) setHere("out");
      },
    );
    return () => {
      clearTimeout(timer);
      asked.abort();
    };
  }, [maybe]);

  if (maybe && here === null) return <DoorGround />;
  // Never sent away without a word (owner, 26 Dec 2026).
  if (here && here !== "out")
    return (
      <SignedIn
        here={here}
        onOpen={() =>
          window.location.assign(safeNextPath(window.location.search))
        }
      />
    );
  return (
    <AccountAuth
      startWith={startWith}
      onAuthenticated={() => {
        const path = safeNextPath(window.location.search);
        settleFreshSignIn(path);
        if (!mayOpenFirstRun()) return window.location.assign(path);
        void pageAfterSignIn(path)
          .catch(() => path)
          .then((page) => window.location.assign(page));
      }}
    />
  );
}
