"use client";

import { AccountAuth } from "../account-auth";
import { pageAfterSignIn } from "../welcome/first-run";
import { mayOpenFirstRun, settleFreshSignIn } from "../welcome/setup-state";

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

/** The sign-in page; /login/password opens it on the password form. */
export function LoginScreen({
  startWith = "email",
}: {
  startWith?: "email" | "password";
}) {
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
