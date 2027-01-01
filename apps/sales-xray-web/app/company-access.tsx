"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSalesXraySignOut } from "./account-navigation";
import { useCompanyOnline } from "./company-online";
import { ConnectCompany } from "./company-connect";
import { CompanyFrame } from "./company-door";
import styles from "./company-door.module.css";
import {
  acceptInvite,
  readPendingInvites,
  type PendingInvite,
} from "./organisation/organisation-api";
import { companyScreen } from "./company-areas";
import { companySettingAllowed } from "./settings/settings-sections";
import { UUID_RE } from "./uuid";
import type { SalesXrayWorkspace } from "./sales-xray-workspaces";
import { dropEarlyReads } from "./early-reads";

export function checkInvitationsAfterSignIn() {
  try {
    sessionStorage.setItem("sx.check-invitations", "1");
  } catch {}
}
export function needsInvitationCheck() {
  try {
    return sessionStorage.getItem("sx.check-invitations") === "1";
  } catch {
    return false;
  }
}
export function checkedInvitations() {
  try {
    sessionStorage.removeItem("sx.check-invitations");
  } catch {}
}

export function inviteFromPath() {
  if (
    typeof window === "undefined" ||
    window.location.pathname.replace(/\/$/, "") !== "/organisation/invites"
  )
    return null;
  const ids = new URLSearchParams(window.location.search).getAll("invite_id");
  return ids.length === 1 && UUID_RE.test(ids[0]) ? ids[0] : null;
}

export function companyRoute(path: string, expanded = false) {
  if (!expanded) return companyScreen(path) !== null;
  const section = path.match(/^\/settings\/(?:group\/)?([^/?#]+)/)?.[1];
  if (section && !companySettingAllowed(section)) return false;
  return (
    !/^\/(?:account|welcome|login|plans|pricing|billing|refunds|apps|testers|review-fixture)(?:\/|$)/.test(
      path,
    ) &&
    !/^\/settings\/(?:group\/)?(?:plan|plan-billing|billing|invoices|usage|subscription|seats|checkout|refunds|upgrade|analysis-time|recording|call-uploads)(?:\/|$)/.test(
      path,
    )
  );
}

export function CompanyRedirect({ to = "/dashboard" }: { to?: string }) {
  useEffect(
    () => window.location.replace(new URL(to, window.location.origin).href),
    [to],
  );
  return <p role="status">Opening Sales XRay…</p>;
}

export function AccessMessage({
  title,
  children,
  retry,
}: {
  title: string;
  children?: ReactNode;
  retry?: () => void;
}) {
  const { signOut, signingOut, error } = useSalesXraySignOut("/login");
  return (
    <CompanyFrame title={title}>
      <div className={styles.body}>
        {children}
        {retry && (
          <button
            className={styles.primary}
            type="button"
            data-sx-feature="company_retry"
            onClick={retry}
          >
            Try again
          </button>
        )}
        <button
          className={styles.secondary}
          type="button"
          data-sx-feature="company_logout"
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </CompanyFrame>
  );
}

type Entry = {
  issued?: boolean;
  expanded?: boolean;
  needsLogin?: boolean;
  login: string;
  invites: PendingInvite[];
};

export async function companyEntry(
  signal: AbortSignal,
  checkInvitations: boolean,
): Promise<Entry> {
  const response = await fetch("/v1/me/company-access", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("Access unavailable");
  const data = await response.json();
  if (typeof data.login !== "string" || typeof data.issued !== "boolean")
    throw new Error("Sign in again");
  const invites =
    data.issued || !checkInvitations
      ? []
      : ((await readPendingInvites(signal)) ?? []);
  return {
    login: data.login,
    issued: data.issued,
    invites,
    needsLogin: data.needs_company_login === true,
    expanded: data.expanded_areas === true,
  };
}

export function CompanyChoices({
  workspaces,
  select,
  entry,
  asked,
  disabled = false,
  failed = false,
  ended = false,
}: {
  workspaces: readonly SalesXrayWorkspace[];
  select: (id: string) => Promise<void>;
  entry: Entry;
  asked?: string | null;
  disabled?: boolean;
  failed?: boolean;
  ended?: boolean;
}) {
  const [joining, setJoining] = useState(false);
  const online = useCompanyOnline();
  const accepting = useRef(false);
  const [accepted, setAccepted] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const commands = useRef(new Map<string, string>());
  const [error, setError] = useState(false);
  const invites = entry.invites.filter(
    (item) => !asked || item.inviteId === asked,
  );
  async function join(item: PendingInvite) {
    if (accepting.current || disabled || !online) return;
    accepting.current = true;
    setJoining(true);
    setError(false);
    try {
      if (accepted.get(item.inviteId) !== item.tenantId) {
        const key = commands.current.get(item.inviteId) ?? crypto.randomUUID();
        commands.current.set(item.inviteId, key);
        const joined = await acceptInvite(item.inviteId, key);
        if (joined.tenantId !== item.tenantId)
          throw new Error("Unexpected company");
        setAccepted((previous) =>
          new Map(previous).set(item.inviteId, item.tenantId),
        );
      }
      dropEarlyReads();
      const response = await fetch("/v1/context", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenant_id: item.tenantId }),
      });
      if (!response.ok || (await response.json()).tenant_id !== item.tenantId)
        throw new Error("Choose company");
      window.location.replace(new URL("/leads", window.location.origin).href);
    } catch {
      accepting.current = false;
      setError(true);
      setJoining(false);
    }
  }
  // Opened to change company, there is a choice and no invitation to miss.
  const stale =
    (!!asked ||
      (!workspaces.length &&
        typeof window !== "undefined" &&
        window.location.pathname.replace(/\/$/, "") ===
          "/organisation/invites")) &&
    !invites.length;
  if (!ended && !invites.length && !workspaces.length)
    return (
      <ConnectCompany
        phone
        login={entry.login}
        stale={stale}
        needsLogin={entry.needsLogin}
      />
    );
  return (
    <AccessMessage
      title={
        stale || ended
          ? "Ask your administrator"
          : invites.length
            ? "Your invitation"
            : "Choose your company"
      }
    >
      {ended && (
        <p>Your company’s access to Sales XRay isn’t available right now.</p>
      )}
      {!online && <p role="status">Reconnect to open a company.</p>}
      {entry.login && (
        <p>
          Signed in as <strong>{entry.login}</strong>
        </p>
      )}
      {stale ? (
        <p>
          This invitation isn’t open for this login. Check the address you were
          invited with or ask for a new invitation.
        </p>
      ) : null}
      {invites.map((item) => (
        <button
          key={item.inviteId}
          className={styles.primary}
          data-sx-feature="company_invite_join"
          type="button"
          disabled={joining || disabled || !online}
          onClick={() => void join(item)}
        >
          {accepted.has(item.inviteId) ? "Open" : "Join"}{" "}
          {item.organisationName}
        </button>
      ))}
      {error && (
        <p role="alert">
          We couldn’t open the invitation. Check your connection and try again.
        </p>
      )}
      {workspaces
        .filter((item) => item.kind === "organisation")
        .map((item) => (
          <button
            key={item.tenant_id}
            type="button"
            className={styles.secondary}
            data-sx-feature="company_choose"
            disabled={joining || disabled || !online}
            onClick={() => void select(item.tenant_id)}
          >
            {item.name}
          </button>
        ))}
      {failed && <p role="alert">Couldn’t open this company. Try again.</p>}
    </AccessMessage>
  );
}

export function InvitationChoices({ phone }: { phone: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [invites, setInvites] = useState<PendingInvite[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    void readPendingInvites(stop.signal).then(
      (items) => {
        if (!stop.signal.aborted) setInvites(items ?? []);
      },
      () => {
        if (!stop.signal.aborted) setFailed(true);
      },
    );
    return () => stop.abort();
  }, [attempt]);
  const asked = inviteFromPath();
  if (failed)
    return (
      <AccessMessage
        title="We couldn’t check your invitations"
        retry={() => {
          setFailed(false);
          setAttempt((n) => n + 1);
        }}
      />
    );
  if (!invites) return <p role="status">Checking invitations…</p>;
  if (!invites.some((i) => !asked || i.inviteId === asked))
    return <ConnectCompany phone={phone} stale />;
  return (
    <CompanyChoices
      workspaces={[]}
      entry={{ login: "", invites }}
      asked={asked}
      select={async () => {}}
    />
  );
}
