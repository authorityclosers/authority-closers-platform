"use client";

import { useEffect, useRef, useState } from "react";

import { useCompanyOnline } from "../company-online";
import { useInApp } from "../in-app-client";
import {
  organisationRequest,
  readMembers,
  seatsFull,
  type OrgMember,
} from "../organisation/organisation-api";
import { can, mayManage } from "../organisation/roles";
import { Button, Dialog, Field } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import styles from "./company-logins.module.css";

type Login = {
  person_id: string;
  login: string;
  state: "active" | "start" | "blocked";
};
type Issued = Login & { start_password: string };
type Action = "create" | "block" | "reset";

export function CompanyLogins() {
  const access = useWorkspaceAccess();
  const phone = useInApp();
  const here = access?.workspaces?.find(
    (row) => row.tenant_id === access.context?.tenantId,
  );
  if (
    phone ||
    access?.status !== "ready" ||
    access.confirmed === false ||
    !access.context ||
    here?.kind !== "organisation" ||
    !can(here.role, "members.manage")
  )
    return null;
  return (
    <LoginManager
      key={access.context.sessionId + here.tenant_id}
      role={here.role!}
      tenant={here.tenant_id}
    />
  );
}

function LoginManager({ role, tenant }: { role: string; tenant: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        data-sx-feature="company_logins"
        onClick={() => setOpen(true)}
      >
        Manage company logins
      </Button>
      {open && (
        <LoginDialog role={role} tenant={tenant} close={() => setOpen(false)} />
      )}
    </>
  );
}

function LoginDialog({
  role,
  tenant,
  close,
}: {
  role: string;
  tenant: string;
  close: () => void;
}) {
  const self = useWorkspaceAccess()?.context?.personId;
  const [rows, setRows] = useState<OrgMember[] | null>(null);
  const [logins, setLogins] = useState<Login[]>([]);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const online = useCompanyOnline();
  const pending = useRef<AbortController | null>(null);
  const retry = useRef<{ intent: string; key: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(20000),
    ]);
    void Promise.all([
      readMembers(signal),
      organisationRequest("/company-logins", { signal }),
    ])
      .then(([people, data]) => {
        if (request.signal.aborted) return;
        const list = (data as { logins: Login[] }).logins;
        if (!Array.isArray(list)) throw new Error();
        setLogins(list);
        setRows(
          people.filter(
            (person) =>
              person.status === "active" &&
              (mayManage(role, person.role) ||
                (role === "owner" && person.personId === self)),
          ),
        );
      })
      .catch(() => {
        if (!request.signal.aborted)
          setError(
            "Couldn’t load members. Check your connection and try again.",
          );
      });
    return () => request.abort();
  }, [role, attempt, self]);
  useEffect(() => {
    function leave() {
      pending.current?.abort();
      close();
    }
    function hidden() {
      if (document.hidden) leave();
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("popstate", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      pending.current?.abort();
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("popstate", leave);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [close]);
  async function change(action: Action, person_id?: string) {
    if (pending.current || !online) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("");
    setIssued(null);
    setError("");
    const body = JSON.stringify({
      action,
      ...(person_id ? { person_id } : { display_name: name.trim() }),
    });
    if (retry.current?.intent !== body)
      retry.current = { intent: body, key: crypto.randomUUID() };
    try {
      const result = (await organisationRequest(
        "/company-logins",
        {
          method: "POST",
          body,
          headers: { "X-SX-Company": tenant },
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(20000),
          ]),
        },
        retry.current.key,
      )) as Login & { start_password: string | null };
      if (controller.signal.aborted) return;
      const { start_password, ...login } = result;
      retry.current = null;
      setLogins((previous) => [
        login,
        ...previous.filter((row) => row.person_id !== login.person_id),
      ]);
      if (start_password) setIssued({ ...login, start_password });
      else setNotice("Company login blocked.");
      if (!person_id) {
        setName("");
        setAttempt((value) => value + 1);
      }
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(
          seatsFull(failure)
            ? "No seats available. Ask an owner to free a seat."
            : "Couldn’t confirm the change. Check the member list before trying again.",
        );
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function handOver(value: Issued, share: boolean) {
    const text = [
      "Company login",
      value.login,
      "Start password",
      value.start_password,
      "Valid for 24 hours",
    ].join("\n");
    setNotice("");
    setError("");
    try {
      if (share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        setNotice("Copied. Give these details only to this seller.");
      }
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError"))
        setError("Select the details and copy them by hand.");
    }
  }
  const disabled = busy || !online;
  return (
    <Dialog open title="Company logins" onClose={close}>
      <div className={styles.stack} data-clarity-mask="true">
        <p>
          The old sign-in still works on the website, and the Android app takes
          the company login. Leads and calls stay with the same person.
        </p>
        {!online && (
          <p role="status">You’re offline. Reconnect to change a login.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {busy ? (
          <p role="status">Saving…</p>
        ) : issued ? (
          <>
            <div className={styles.row}>
              <p>Company login</p>
              <strong>{issued.login}</strong>
              <p>Start password</p>
              <strong>{issued.start_password}</strong>
            </div>
            <p>Valid for 24 hours. You will not see this password again.</p>
            <div className={styles.actions}>
              <Button
                variant="primary"
                data-sx-feature="company_login_copy"
                onClick={() => void handOver(issued, false)}
              >
                Copy
              </Button>
              {typeof navigator.share === "function" && (
                <Button
                  data-sx-feature="company_login_share"
                  onClick={() => void handOver(issued, true)}
                >
                  Share
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={disabled}
                data-sx-feature="company_login_replace"
                onClick={() => void change("reset", issued.person_id)}
              >
                Make a new one
              </Button>
              <Button
                variant="ghost"
                data-sx-feature="company_login_done"
                onClick={close}
              >
                Done
              </Button>
            </div>
          </>
        ) : !rows ? (
          error ? (
            <Button
              disabled={!online}
              data-sx-feature="company_login_retry"
              onClick={() => {
                setError("");
                setAttempt((value) => value + 1);
              }}
            >
              Try again
            </Button>
          ) : (
            <p role="status">Loading members…</p>
          )
        ) : (
          <>
            {rows.length === 0 && (
              <p>No sellers yet. Add a new seller below.</p>
            )}
            {rows.map((person) => {
              if (person.status !== "active") return null;
              const login = logins.find(
                (row) => row.person_id === person.personId,
              );
              return (
                <div className={styles.row} key={person.personId}>
                  <strong>{person.name || person.email || "Seller"}</strong>
                  {person.name && person.email && <p>{person.email}</p>}
                  {login && (
                    <p>
                      {login.login} ·{" "}
                      {login.state === "blocked"
                        ? "Blocked"
                        : login.state === "start"
                          ? "Awaiting first sign-in"
                          : "Active"}
                    </p>
                  )}
                  <div className={styles.actions}>
                    <Button
                      disabled={disabled}
                      data-sx-feature="company_login_issue"
                      onClick={() =>
                        void change(login ? "reset" : "create", person.personId)
                      }
                    >
                      {!login
                        ? "Give company login"
                        : login.state === "blocked"
                          ? "Unblock and reset"
                          : "Reset password"}
                    </Button>
                    {login && login.state !== "blocked" && (
                      <Button
                        variant="ghost"
                        disabled={disabled}
                        data-sx-feature="company_login_block"
                        onClick={() => void change("block", person.personId)}
                      >
                        Block login
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
            <form
              className={styles.stack}
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim()) void change("create");
              }}
            >
              <Field
                label="New seller’s name"
                hint="For someone who isn’t already a member. This uses one seat."
              >
                <input
                  data-sx-feature="company_login_seller"
                  autoComplete="off"
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Button
                type="submit"
                data-sx-feature="company_login_new"
                data-sx-kind="submit"
                disabled={disabled || !name.trim()}
              >
                Add seller and give login
              </Button>
            </form>
          </>
        )}
      </div>
    </Dialog>
  );
}
