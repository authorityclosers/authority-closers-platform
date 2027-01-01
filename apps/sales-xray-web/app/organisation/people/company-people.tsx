"use client";

import { CheckCircle2, ChevronRight, Smartphone, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCompanyArea } from "../../company-areas";
import { readPhones, type TeamPhone } from "../../capture-setup/company-health";
import { inCompanyWorkspace } from "../../capture-setup/company-call-log";
import { lastChecked } from "../../capture-setup/company-start";
import { CallRowsSkeleton } from "../../calls/call-rows-skeleton";
import css from "../../calls/company-calls.module.css";
import { displayName } from "../../display-name";
import { Sheet } from "../../ui/sheet";
import { Button } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { Initials } from "../family";
import {
  addMember,
  OrgApiError,
  organisationRequest,
  readMembers,
  readOrganisation,
  removeMember,
  revokeInvite,
  type OrgMember,
  type OrgRole,
} from "../organisation-api";
import { can, mayManage, roleLabel } from "../roles";

type Login = {
  person_id: string;
  login: string;
  state: "active" | "start" | "blocked";
};
type Directory = {
  members: OrgMember[];
  phones: TeamPhone[] | null;
  logins: Login[] | null;
  role: OrgRole;
};
type Action =
  | { step: "invite" }
  | { step: "member" | "remove" | "reset"; member: OrgMember }
  | { step: "issued"; personId: string; login: string; password: string };
const stateWords: Record<string, string> = {
  members: "Members",
  silent: "No update for a day",
  paused_signed_out: "Paused · sign in again",
  paused_permission: "Paused · phone permission needed",
  paused_other_company: "Paused · another company selected",
  on: "Connected",
  never: "Never set up",
  invited: "Invited",
  unknown: "Phone status unavailable",
  other: "Other team members",
};
const nameOf = (m: OrgMember) =>
  m.name ? displayName(m.name) : m.email || roleLabel(m.role);
const idOf = (m: OrgMember) => m.personId ?? m.inviteId;

export function CompanyPeople() {
  const access = useWorkspaceAccess();
  const ctx = access?.context;
  if (
    !ctx ||
    access?.confirmed === false ||
    access?.status !== "ready" ||
    !access.authenticated ||
    !inCompanyWorkspace(access) ||
    !can(ctx.role, "members.manage")
  )
    return <p>Only administrators can manage people.</p>;
  if (access.issuedCompanyLogin)
    return (
      <p>
        Use the website with your own sign-in to invite people, manage company
        logins or remove members.
      </p>
    );
  return (
    <DirectoryView
      key={[ctx.tenantId, ctx.personId, ctx.sessionId, ctx.role].join(":")}
      tenantId={ctx.tenantId}
      personId={ctx.personId}
    />
  );
}

function DirectoryView({
  tenantId,
  personId,
}: {
  tenantId: string;
  personId: string;
}) {
  const limited = !!useCompanyArea();
  const [data, setData] = useState<Directory | null>(null);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    const disconnected = () => {
      setOffline(true);
      setAction(null);
    };
    const connected = () => setOffline(false);
    window.addEventListener("offline", disconnected);
    window.addEventListener("online", connected);
    return () => {
      window.removeEventListener("offline", disconnected);
      window.removeEventListener("online", connected);
    };
  }, []);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const lock = useRef(false);
  const loginKeys = useRef(new Map<string, string>());
  const pending = useRef<AbortController | null>(null);
  const retry = () => setVersion((v) => v + 1);
  useEffect(() => {
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    async function load() {
      const org = await readOrganisation(signal);
      if (
        signal.aborted ||
        org.tenantId !== tenantId ||
        !can(org.role, "members.manage")
      )
        throw Error();
      const [members, phones, logins] = await Promise.all([
        readMembers(signal),
        limited
          ? []
          : readPhones({ tenantId, personId }, signal).catch(() => null),
        organisationRequest("/company-logins", { signal })
          .then((value) => {
            const result = (value as { logins?: Login[] })?.logins;
            return Array.isArray(result) ? result : null;
          })
          .catch(() => null),
      ]);
      if (signal.aborted) return;
      setData({ role: org.role, members, phones, logins });
      setFailed(false);
    }
    void load().catch((e: unknown) => {
      if (!signal.aborted) {
        setFailed(true);
        if (
          !(
            e instanceof TypeError ||
            (e instanceof OrgApiError && e.status >= 500)
          )
        )
          setData(null);
        setAction(null);
      }
    });
    const refresh = () => {
      if (!document.hidden) retry();
    };
    window.addEventListener("online", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      ctrl.abort();
      window.removeEventListener("online", refresh);
      clearInterval(timer);
    };
  }, [tenantId, personId, version, limited]);
  useEffect(() => {
    const clear = () => setAction((a) => (a?.step === "issued" ? null : a));
    window.addEventListener("pagehide", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      pending.current?.abort();
      window.removeEventListener("pagehide", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, []);
  function open(next: Action | null) {
    if (lock.current) return;
    setIssue("");
    setFeedback("");
    setAction(next);
    setName("");
    setEmail("");
  }
  async function run(fn: (signal: AbortSignal) => Promise<Action | null>) {
    if (lock.current || offline || failed) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    const ctrl = new AbortController();
    pending.current = ctrl;
    try {
      const org = await readOrganisation(ctrl.signal);
      if (
        org.tenantId !== tenantId ||
        !can(org.role, "members.manage") ||
        ctrl.signal.aborted
      )
        throw Error();
      const result = await fn(ctrl.signal);
      if (ctrl.signal.aborted) return;
      setFeedback("");
      setAction(document.hidden && result?.step === "issued" ? null : result);
      retry();
    } catch {
      if (!ctrl.signal.aborted)
        setIssue(
          "Couldn’t confirm the change. Check your connection and company access, then try again.",
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function issueLogin(member?: OrgMember, reset = false) {
    if (
      member &&
      (!member.personId ||
        !(member.personId === personId
          ? data?.role === "owner" && member.role === "owner"
          : mayManage(data?.role, member.role)))
    )
      return;
    void run(async (signal) => {
      const body = JSON.stringify({
        action: reset ? "reset" : "create",
        ...(member
          ? { person_id: member.personId }
          : { display_name: name.trim() }),
      });
      const key = loginKeys.current.get(body) ?? crypto.randomUUID();
      loginKeys.current.set(body, key);
      const result = (await organisationRequest(
        "/company-logins",
        {
          method: "POST",
          signal,
          headers: { "X-SX-Company": tenantId },
          body,
        },
        key,
      )) as Login & { start_password: string | null };
      if (
        !result.start_password ||
        !result.login ||
        (member && result.person_id !== member.personId)
      )
        throw Error();
      loginKeys.current.delete(body);
      return {
        step: "issued",
        personId: result.person_id,
        login: result.login,
        password: result.start_password,
      };
    });
  }
  async function transfer(text: string, share = false) {
    setFeedback("");
    try {
      if (share) {
        if (!navigator.share) {
          setFeedback(
            "Sharing isn’t available here. Use Copy and give the login to this seller privately.",
          );
          return;
        }
        await navigator.share({ text });
      } else {
        await navigator.clipboard.writeText(text);
        setFeedback("Copied");
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setFeedback("Couldn’t share. Select the text and copy it.");
    }
  }
  if (!data)
    return failed ? (
      <div role="status">
        Couldn’t load your team. <Button onClick={retry}>Try again</Button>
      </div>
    ) : (
      <CallRowsSkeleton label="Loading your team" />
    );
  const reports = data.phones?.some((p) => p.state !== "never")
    ? data.phones
    : null;
  const phones = new Map(reports?.map((p) => [p.personId, p]));
  const logins = new Map(data.logins?.map((l) => [l.person_id, l]));
  const groups = new Map<string, OrgMember[]>();
  for (const member of data.members) {
    const state =
      member.status === "invited"
        ? "invited"
        : !reports
          ? "members"
          : !can(member.role, "leads.work")
            ? "other"
            : (phones.get(member.personId)?.state ?? "unknown");
    groups.set(state, [...(groups.get(state) ?? []), member]);
  }
  const member = action && "member" in action ? action.member : null;
  const recipient =
    action?.step === "issued"
      ? data.members.find((m) => m.personId === action.personId)
      : null;
  const phone = member?.personId ? phones.get(member.personId) : null;
  const stale = offline || failed;
  const editable =
    member && member.personId !== personId && mayManage(data.role, member.role);
  const canIssue =
    editable ||
    (member?.personId === personId &&
      member.role === "owner" &&
      data.role === "owner");
  const login = member?.personId ? logins.get(member.personId) : null;
  const title =
    action?.step === "invite"
      ? "Invite a teammate"
      : action?.step === "issued"
        ? "Company login"
        : member
          ? nameOf(member)
          : "Your team";
  return (
    <section className={css.page}>
      <header>
        <h1>Your team</h1>
        {reports && (
          <p className={css.sub}>
            {reports.filter((p) => p.state === "on").length} of {reports.length}{" "}
            phones connected
          </p>
        )}
      </header>
      {stale && (
        <p role="status">
          Showing previous checks. Reconnect to manage your team.{" "}
          <Button onClick={retry}>Try again</Button>
        </p>
      )}
      {!stale && (!data.phones || !data.logins) && (
        <p role="status">
          Some details are unavailable.{" "}
          <Button onClick={retry}>Try again</Button>
        </p>
      )}
      {!data.members.length && <p>Invite a seller to join your team.</p>}
      {Object.entries(stateWords).map(([state, words]) => {
        const members = groups.get(state);
        if (!members?.length) return null;
        return (
          <section key={state} className={css.section}>
            <h2 className={state === "on" ? css.good : undefined}>
              {state === "on" ? (
                <CheckCircle2 size={19} />
              ) : reports && state !== "invited" ? (
                <Smartphone size={19} />
              ) : null}
              {words}
            </h2>
            <div className={css.card}>
              {members.map((m) => {
                const checked = m.personId
                  ? phones.get(m.personId)?.lastCheckedAt
                  : null;
                return (
                  <div className={css.item} key={idOf(m)}>
                    <button
                      disabled={stale}
                      className={css.row}
                      type="button"
                      onClick={() => open({ step: "member", member: m })}
                    >
                      <Initials id={idOf(m)} name={nameOf(m)} size={46} />
                      <span className={css.info}>
                        <strong>{nameOf(m)}</strong>
                        <small>
                          {m.role === "admin"
                            ? "Administrator"
                            : roleLabel(m.role)}
                        </small>
                      </span>
                      {checked && (
                        <time dateTime={new Date(checked).toISOString()}>
                          {lastChecked(checked, Date.now()).replace(
                            "Last checked ",
                            "",
                          )}
                        </time>
                      )}
                      <ChevronRight size={17} />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      <Button
        disabled={stale}
        variant="primary"
        onClick={() => open({ step: "invite" })}
      >
        <UserPlus size={19} /> Invite a teammate
      </Button>
      <Sheet open={!!action} title={title} onClose={() => open(null)}>
        <div className={css.form}>
          {action?.step === "invite" && (
            <>
              <form
                className={css.form}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await addMember(email.trim().toLowerCase(), "member");
                    return null;
                  });
                }}
              >
                <label>
                  Work email
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="off"
                  />
                </label>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || !email.trim()}
                >
                  Invite seller
                </Button>
              </form>
              {data.logins && (
                <>
                  <p>Or give a new seller a company login.</p>
                  <label>
                    Seller name
                    <input
                      value={name}
                      maxLength={100}
                      onChange={(e) => setName(e.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <Button
                    onClick={() => issueLogin()}
                    disabled={busy || !name.trim()}
                  >
                    Give company login
                  </Button>
                </>
              )}
            </>
          )}
          {member && action?.step === "member" && (
            <>
              {member.email && <p>{member.email}</p>}
              {reports && member.personId && (
                <p>
                  {stateWords[phones.get(member.personId)?.state ?? "unknown"]}
                </p>
              )}
              {phone?.lastCheckedAt && (
                <p>
                  Last checked{" "}
                  {new Date(phone.lastCheckedAt).toLocaleString("en-IN", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </p>
              )}
              {phone?.state === "silent" && (
                <Button
                  onClick={() =>
                    void transfer(
                      "Please open Sales XRay and check your phone status on Home.",
                    )
                  }
                >
                  Copy reminder
                </Button>
              )}
              {editable && data.logins && (
                <p>
                  Their usual sign-in still works on the website, and their
                  company login opens the same leads in the phone app.
                </p>
              )}
              {login && (
                <p>
                  Company login · {login.login} ·{" "}
                  {login.state === "start"
                    ? "First sign-in pending"
                    : login.state === "blocked"
                      ? "Blocked"
                      : "Active"}
                </p>
              )}
              {canIssue &&
                member.personId &&
                data.logins &&
                (login ? (
                  <Button onClick={() => open({ step: "reset", member })}>
                    Reset company login
                  </Button>
                ) : (
                  <Button disabled={busy} onClick={() => issueLogin(member)}>
                    Give company login
                  </Button>
                ))}
              {editable && (
                <Button
                  disabled={busy}
                  onClick={() => open({ step: "remove", member })}
                >
                  {member.personId ? "Remove from team" : "Cancel invitation"}
                </Button>
              )}
            </>
          )}
          {action?.step === "issued" && (
            <>
              <p>
                Valid for 24 hours. You will not see this password again. Give
                it only to this seller. They must choose a new password at
                sign-in.
              </p>
              <p>
                Login <strong>{action.login}</strong>
              </p>
              <p>
                Start password <strong>{action.password}</strong>
              </p>
              <div className={css.actions}>
                <Button onClick={() => void transfer(loginText(action))}>
                  Copy
                </Button>
                <Button onClick={() => void transfer(loginText(action), true)}>
                  Share
                </Button>
              </div>
              {recipient && (
                <Button
                  onClick={() => open({ step: "reset", member: recipient })}
                >
                  Make a new one
                </Button>
              )}
              <Button variant="primary" onClick={() => open(null)}>
                Done
              </Button>
            </>
          )}
          {member && editable && action?.step === "reset" && (
            <>
              <p>
                The old password will stop working. Give this seller a new
                starting password?
              </p>
              <Button disabled={busy} onClick={() => issueLogin(member, true)}>
                Reset login
              </Button>
            </>
          )}
          {member && editable && action?.step === "remove" && (
            <>
              <p>
                {member.personId
                  ? "This person will lose access to your company."
                  : "This invitation will stop working."}
              </p>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (member.status === "active")
                      await removeMember(member.personId);
                    else await revokeInvite(member.inviteId);
                    return null;
                  })
                }
              >
                {member.personId ? "Confirm removal" : "Confirm cancellation"}
              </Button>
            </>
          )}
          {feedback && <p role="status">{feedback}</p>}
          {issue && <p role="alert">{issue}</p>}
          {busy && <p role="status">Saving…</p>}
        </div>
      </Sheet>
    </section>
  );
}

function loginText({ login, password }: Extract<Action, { step: "issued" }>) {
  return [
    "Sales XRay",
    "Company login: " + login,
    "Start password: " + password,
    "Valid for 24 hours. Choose your own password at sign-in.",
  ].join("\n");
}
