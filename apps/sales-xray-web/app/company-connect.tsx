"use client";

import {
  Building2,
  CheckCheck,
  ExternalLink,
  MailOpen,
  Moon,
  Sun,
  UserRound,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { DeleteAccountRow } from "./account-delete";
import { useSalesXraySignOut } from "./account-navigation";
import { useTheme } from "./lightbox/theme-provider";
import { BrandMark } from "./shell/brand-lockup";
import { createOrganisation } from "./organisation/organisation-api";
import { dropEarlyReads } from "./early-reads";
import { useDesk } from "./ui/desk";
import styles from "./company-door.module.css";

export const HELP_PATH = "/help/your-data";
const support = "admin@authorityclosers.com";

function AccessPage({
  children,
  login,
}: {
  children: ReactNode;
  login?: string;
}) {
  const theme = useTheme();
  const dark = theme?.resolved === "dark";
  const Mode = dark ? Sun : Moon;
  return (
    <main className={`xray-app ${styles.page} ${styles.connect}`}>
      <header className={styles.bar}>
        <div className={styles.brand} role="img" aria-label="Sales XRay">
          <BrandMark markOnly />
          <span>Sales XRay</span>
        </div>
        {theme && (
          <button
            type="button"
            data-sx-feature="access_theme"
            aria-label={dark ? "Use light theme" : "Use dark theme"}
            onClick={() => theme.setPreference(dark ? "light" : "dark")}
          >
            <Mode aria-hidden size={21} />
          </button>
        )}
      </header>
      {login !== undefined && (
        <div className={styles.identity} data-clarity-mask="true">
          <span aria-hidden>
            {login ? login.slice(0, 1).toUpperCase() : <UserRound />}
          </span>
          <div>
            <small>
              <CheckCheck size={16} aria-hidden /> Signed in
            </small>
            {login && <strong>{login}</strong>}
          </div>
        </div>
      )}
      {children}
    </main>
  );
}

function useAddress(login?: string) {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    if (login !== undefined) return;
    const stop = new AbortController();
    void fetch("/v1/me", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: stop.signal,
    })
      .then(async (r) => (r.ok ? r.json() : null))
      .then((person) => {
        if (!stop.signal.aborted && typeof person?.email === "string")
          setAddress(person.email);
      })
      .catch(() => {});
    return () => stop.abort();
  }, [login]);
  return login ?? address;
}
function UseAnotherAccount({ busy = false }: { busy?: boolean }) {
  const { signOut, signingOut, error } = useSalesXraySignOut("/login");
  return (
    <>
      {" "}
      <button
        className={styles.quiet}
        type="button"
        disabled={signingOut || busy}
        data-sx-feature="company_logout"
        onClick={() => void signOut()}
      >
        {signingOut ? "Signing out…" : "Use another account"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function ConnectCompany({
  phone,
  login,
  stale = false,
  needsLogin = false,
}: {
  phone: boolean;
  login?: string;
  stale?: boolean;
  needsLogin?: boolean;
}) {
  const invitationLink = stale ? (
    <a
      className={styles.secondary}
      href="/dashboard"
      data-sx-feature="company_invite_back"
    >
      Back
    </a>
  ) : (
    <a
      className={styles.secondary}
      href="/organisation/invites"
      data-sx-feature="company_find_invite"
    >
      <MailOpen size={21} aria-hidden />
      Join with an invitation
    </a>
  );
  const address = useAddress(login);
  const desk = useDesk();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const request = useRef<{ name: string; key: string; tenant?: string } | null>(
    null,
  );
  const sending = useRef(false);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const name = String(new FormData(event.currentTarget).get("company") ?? "")
      .trim()
      .replace(/\s+/g, " ");
    if (name.length < 2 || name.length > 80) {
      setFailure(true);
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailure(false);
    try {
      if (request.current?.name !== name)
        request.current = { name, key: crypto.randomUUID() };
      const command = request.current;
      command.tenant ??= (await createOrganisation(name, command.key)).tenantId;
      dropEarlyReads();
      const response = await fetch("/v1/context", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenant_id: command.tenant }),
      });
      if (!response.ok || (await response.json()).tenant_id !== command.tenant)
        throw new Error("Choose company");
      window.location.replace(
        new URL("/dashboard", window.location.origin).href,
      );
    } catch {
      setFailure(true);
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <AccessPage login={address ?? ""}>
      {!phone && <UseAnotherAccount busy={busy} />}
      <section className={styles.center}>
        <span className={styles.companyIcon}>
          <Building2 size={40} aria-hidden />
        </span>
        <h1>
          {phone
            ? "Ask your administrator for an invitation."
            : creating
              ? "Create your company"
              : "Connect your company"}
        </h1>
        {needsLogin && <p>Ask your administrator for your company login.</p>}
        {stale && (
          <p>
            This invitation isn’t open for this login. Check the address you
            were invited with.
          </p>
        )}
        {phone ? (
          <>
            {invitationLink}
            <p>Is your company new here? It is set up on the website.</p>
          </>
        ) : creating ? (
          <form
            className={styles.form}
            onSubmit={(event) => void create(event)}
          >
            <label htmlFor="new-company">Company name</label>
            <div className={styles.field}>
              <input
                id="new-company"
                name="company"
                data-sx-feature="company_name"
                minLength={2}
                maxLength={80}
                required
                disabled={busy}
                autoComplete="organization"
              />
            </div>
            {failure && (
              <p role="alert">
                We couldn’t open your company. Check the name and your
                connection, then try again.
              </p>
            )}
            <button
              className={styles.primary}
              type="submit"
              data-sx-feature="company_confirm"
              disabled={busy}
            >
              {busy ? "Opening…" : "Create your company"}
            </button>
            <button
              className={styles.quiet}
              type="button"
              data-sx-feature="company_cancel"
              disabled={busy}
              onClick={() => setCreating(false)}
            >
              Back
            </button>
          </form>
        ) : (
          <>
            <p>Ask your administrator for an invitation.</p>
            {invitationLink}
            <p>Is your company new here? Set it up here.</p>
            <button
              className={styles.primary}
              data-sx-feature="company_start"
              type="button"
              onClick={() => setCreating(true)}
            >
              <Building2 size={21} aria-hidden />
              Create your company
            </button>
          </>
        )}
      </section>
      {phone ? (
        <a
          className={styles.primary}
          data-sx-feature="company_open_website"
          href={`https://app.salesxray.in${HELP_PATH}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={20} aria-hidden />
          Help and your data
        </a>
      ) : (
        <a
          className={styles.quiet}
          data-sx-feature="company_own_data"
          href={HELP_PATH}
        >
          Get a copy of your data or delete it
        </a>
      )}
      {desk ? (
        <DeleteAccountRow rows />
      ) : (
        <ul className={styles.rows}>
          <DeleteAccountRow rows />
        </ul>
      )}
      {phone && <UseAnotherAccount busy={busy} />}
    </AccessPage>
  );
}

const kinds = [
  "Saved chats",
  "Practice",
  "Connected apps",
  "Account",
  "Leads, calls and reports",
  "All my data",
];
export function DataHelp() {
  const login = useAddress();
  const [action, setAction] = useState("Get a copy");
  const [kind, setKind] = useState(kinds[0]);
  const subject =
    action === "Get a copy" ? "Copy of my data" : "Delete my data";
  const body = `Please review my request to ${action.toLowerCase()} of the following Sales XRay data linked to my account. If needed, my company and login are:\n\n${kind}\n\nPlease confirm receipt and any steps needed to verify my identity.`;
  const url = `mailto:${support}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return (
    <AccessPage login={login}>
      {login !== undefined && <UseAnotherAccount />}
      <section className={styles.center}>
        <h1>Help and your data</h1>
        <p>
          Use your account email if you have one. If you lost access or had no
          email on your account, include your company and login instead. Never
          send your password. We’ll check it belongs to you before acting.
          Nothing is deleted automatically.
        </p>
        <label>
          What would you like to do?
          <select
            value={action}
            data-sx-feature="data_request_action"
            onChange={(event) => setAction(event.target.value)}
          >
            <option>Get a copy</option>
            <option>Request deletion</option>
          </select>
        </label>
        <label>
          Which of your data?
          <select
            value={kind}
            data-sx-feature="data_request_scope"
            onChange={(event) => setKind(event.target.value)}
          >
            {kinds.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <a
          href={url}
          className={styles.primary}
          data-sx-feature="data_request_email"
        >
          Open email draft
        </a>
        <p>
          Review the draft and press Send in your email app. You can also write
          to <strong>{support}</strong> with your request.
        </p>
      </section>
      <a
        href="/dashboard"
        className={styles.quiet}
        data-sx-feature="data_request_back"
      >
        Back to Sales XRay
      </a>
    </AccessPage>
  );
}
