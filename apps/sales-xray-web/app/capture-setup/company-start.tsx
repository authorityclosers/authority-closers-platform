"use client";

import {
  ArrowRight,
  BookUser,
  CardSim,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { requestWorkspace } from "../call-ownership";
import {
  callLogStatus,
  allowCompanyCallLog,
  phoneHistory,
  setupOpen,
  turnCallLog,
} from "../leads/native-phone";
import styles from "../leads/phone-onboarding.module.css";
import { useAppRouter } from "../shell/app-router";
import css from "../calls/company-calls.module.css";
import { Sheet } from "../ui/sheet";
import { Button } from "../ui/kit";
import { useBackClose } from "../ui/back-close";
import { useWorkspaceAccess } from "../workspace-access";
import { logCallsByHand } from "./company-call-log";
import {
  HEALTH,
  SETUP,
  type Health,
  usePhoneHealth,
  usePhoneIdentity,
} from "./company-health";

function seen(identity: string, write = false) {
  const key = "sx.history.1." + identity;
  try {
    if (write) localStorage.setItem(key, "done");
    return localStorage.getItem(key) === "done";
  } catch {
    return false;
  }
}

export function CompanyStart() {
  const identity = usePhoneIdentity();
  const health = usePhoneHealth(identity);
  const access = useWorkspaceAccess();
  const company = access?.workspaces?.find(
    (w) => w.tenant_id === access.context?.tenantId,
  )?.name;
  if (!identity || !health || !company) return null;
  return (
    <Start
      key={identity}
      company={company}
      identity={identity}
      health={health}
    />
  );
}

function Start({
  identity,
  health,
  company,
}: {
  identity: string;
  health: Health;
  company: string;
}) {
  const [open, setOpen] = useState(
    () => health.state === "off" && !seen(identity),
  );
  const [skipSim, setSkipSim] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sim, setSim] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const pick = health.state === "on" && health.sim === "ask";
  const visible =
    (open && health.state === "off") ||
    (pick && !skipSim && (open || health.sims.length > 0));
  useEffect(() => {
    const start = () => {
      setSkipSim(false);
      setOpen(true);
      setFailed(false);
    };
    window.addEventListener(SETUP, start);
    return () => window.removeEventListener(SETUP, start);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, [visible]);
  function close() {
    if (busy) return;
    seen(identity, true);
    setOpen(false);
    if (pick) setSkipSim(true);
    else logCallsByHand();
  }
  useBackClose(visible, close);
  if (!visible) return null;
  async function allow() {
    if (busy || (pick && !health.sims.some((s) => s.id === sim))) return;
    setBusy(true);
    setFailed(false);
    try {
      if (pick && (await phoneHistory("chooseSim", sim)) === false)
        throw Error();
      if (!pick) {
        const outcome = await allowCompanyCallLog();
        if ("error" in outcome) throw Error();
        if (!outcome.status.on) logCallsByHand();
      }
      if (pick) setSkipSim(true);
      seen(identity, true);
      setOpen(false);
      window.dispatchEvent(new Event(HEALTH));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className={styles.page}
      aria-labelledby="history-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className={styles.body + " " + css.disclosure}>
        <h1 className={css.title} id="history-title">
          {pick ? "Which SIM is for work?" : "Log work calls"}
        </h1>
        {!pick && (
          <>
            <p className={styles.line}>
              Sales XRay collects call history from your work SIM (number, time,
              length, in or out) to save calls with your company’s leads, even
              when the app is closed or not in use.
            </p>
            <div className={css.card}>
              <div className={css.item}>
                <strong className={css.label}>
                  <BookUser size={20} />
                  Saved to leads
                </strong>
                <p className={styles.line}>
                  These calls are sent to {company}. You, owners,
                  administrators, sales managers and viewers can see them.
                </p>
              </div>
              <div className={css.item}>
                <strong className={css.label}>
                  <ShieldCheck size={20} />
                  Stays on your phone
                </strong>
                <p className={styles.line}>
                  Other calls are checked on this phone and never sent.
                </p>
              </div>
              <div className={css.item}>
                <strong className={css.label}>
                  <CardSim size={20} />
                  Work SIM only
                </strong>
                <p className={styles.line}>
                  With two SIMs you then choose your work SIM. Until you choose,
                  no call is saved or sent.
                </p>
              </div>
            </div>
            <p className={styles.line}>
              Switch this off in Settings under Call logging. You can log calls
              by hand from a lead.
            </p>
            <a href="/privacy">Privacy policy</a>
          </>
        )}
        {pick && !health.sims.length && (
          <p className={styles.line}>
            Make a call on your work SIM first, then come back to choose it.
          </p>
        )}
        {pick && (
          <div role="group" aria-label="Work SIM">
            <div className={styles.sims}>
              {health.sims.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={sim === s.id}
                  onClick={() => setSim(s.id)}
                >
                  {s.label || "SIM " + (i + 1)}
                </button>
              ))}
            </div>
          </div>
        )}
        {failed && (
          <p role="alert">
            Couldn’t set up call history. Check your connection and try again.
          </p>
        )}
      </div>
      <div className={styles.actions}>
        {!pick && (
          <span className={css.sub}>
            Android will ask for access to call history.
          </span>
        )}
        <Button
          variant="primary"
          disabled={busy || (pick && !sim)}
          onClick={() => void allow()}
        >
          {pick ? "Use work SIM" : "Log work calls"} <ArrowRight size={18} />
        </Button>
        <Button variant="ghost" disabled={busy} onClick={close}>
          Not now
        </Button>
      </div>
    </dialog>
  );
}

export function lastChecked(at: number | null, now: number) {
  if (!at) return "Waiting for the first check";
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (!minutes) return "Last checked just now";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return (
    "Last checked " + count + " " + unit + (count === 1 ? "" : "s") + " ago"
  );
}

function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function HistoryLine({ health }: { health: Health }) {
  const access = useWorkspaceAccess();
  const router = useAppRouter();
  const now = useClock();
  const [sheet, setSheet] = useState<"stop" | "switch" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const identity = usePhoneIdentity();
  if (!identity) return null;
  const start = () => window.dispatchEvent(new Event(SETUP));
  async function stop() {
    if (busy || !identity) return;
    setBusy(true);
    const result = await turnCallLog(false, "");
    setBusy(false);
    if ("error" in result || result.status.on) {
      setFailed(true);
      return;
    }
    seen(identity, true);
    setSheet(null);
    window.dispatchEvent(new Event(HEALTH));
  }
  if (health.state === "paused_signed_out")
    return (
      <p>
        Call history paused. Your calls are kept.{" "}
        <Button onClick={() => router?.push("/login?next=%2Fdashboard")}>
          Sign in again
        </Button>
      </p>
    );
  if (health.state === "paused_permission")
    return (
      <p>
        Call history paused. Allow call history in your phone settings.{" "}
        <Button
          onClick={() =>
            void setupOpen("appSettings").then((ok) => setFailed(!ok))
          }
        >
          Open settings
        </Button>
        {failed && " Open Permissions for Sales XRay."}
      </p>
    );
  if (health.state === "paused_other_company") {
    const others =
      access?.workspaces?.filter(
        (w) =>
          w.kind === "organisation" && w.tenant_id !== access.context?.tenantId,
      ) ?? [];
    return (
      <>
        <p>
          Call history paused. Return to the company you set it up for.{" "}
          <Button
            onClick={() =>
              others.length
                ? setSheet("switch")
                : router?.push("/login?next=%2Fdashboard")
            }
          >
            Switch company
          </Button>
        </p>
        <Sheet
          open={sheet === "switch"}
          onClose={() => setSheet(null)}
          title="Switch company"
        >
          {others.map((w) => (
            <Button
              key={w.tenant_id}
              onClick={() => {
                setSheet(null);
                requestWorkspace(w.tenant_id, "/dashboard");
              }}
            >
              {w.name}
            </Button>
          ))}
        </Sheet>
      </>
    );
  }
  if (health.state === "off")
    return (
      <p>
        Log calls by hand from a lead.{" "}
        <Button onClick={start}>Set up call history</Button>
      </p>
    );
  if (health.sim === "ask")
    return (
      <p>
        Call history paused. <Button onClick={start}>Choose work SIM</Button>
      </p>
    );
  async function check() {
    setBusy(true);
    setFailed(false);
    try {
      if ((await phoneHistory("checkCallsNow")) === false) throw Error();
      setSheet(null);
      window.dispatchEvent(new Event(HEALTH));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const reason = health.reason;
  if (reason === "offline")
    return <span>Offline. Calls will sync when you reconnect.</span>;
  if (reason === "server" || reason === "error" || reason === "battery")
    return (
      <span>
        {reason === "battery"
          ? "Battery limits may delay calls."
          : "Couldn’t check calls."}{" "}
        <Button disabled={busy} onClick={() => void check()}>
          Check now
        </Button>
        {failed && " Try again when connected."}
      </span>
    );
  return (
    <>
      <span>
        {health.lastCheckedAt !== null && (
          <>
            <RefreshCw size={14} aria-hidden="true" />{" "}
            {lastChecked(health.lastCheckedAt, now)}
          </>
        )}
        {health.waiting > 0 &&
          (health.lastCheckedAt !== null ? " · " : "") +
            health.waiting +
            " waiting"}
      </span>{" "}
      <Button variant="ghost" onClick={() => setSheet("stop")}>
        Call history
      </Button>
      <Sheet
        open={sheet === "stop"}
        onClose={() => setSheet(null)}
        title="Call history"
      >
        <p>
          Calls with leads are logged automatically. Turn this off to log calls
          by hand.
        </p>
        <Button disabled={busy} onClick={() => void check()}>
          Check calls now
        </Button>
        <Button disabled={busy} onClick={() => void stop()}>
          Turn off call history
        </Button>
        {failed && <p role="alert">Couldn’t update call history. Try again.</p>}
      </Sheet>
    </>
  );
}

export function CompanyHistory() {
  const identity = usePhoneIdentity();
  const health = usePhoneHealth(identity);
  return identity && health ? (
    <Logging key={identity} health={health} identity={identity} />
  ) : null;
}

function Logging({ health, identity }: { health: Health; identity: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const now = useClock();
  const [line, setLine] = useState("");
  const enabled = health.state !== "off";
  const paused = enabled && (health.state !== "on" || health.sim === "ask");
  useEffect(() => {
    if (health.state !== "on" || health.sim !== "chosen") return;
    let current = true;
    void callLogStatus().then((status) => {
      if (current)
        setLine(status?.sims.find((s) => s.id === status.sim)?.label || "");
    });
    return () => {
      current = false;
    };
  }, [health]);
  async function toggle() {
    if (busy) return;
    if (!enabled) {
      window.dispatchEvent(new Event(SETUP));
      return;
    }
    setBusy(true);
    setFailed(false);
    const result = await turnCallLog(false, "");
    setBusy(false);
    if ("error" in result || result.status.on) {
      setFailed(true);
      return;
    }
    seen(identity, true);
    window.dispatchEvent(new Event(HEALTH));
  }
  return (
    <section className={css.form} aria-label="Call logging">
      <button
        className={css.row}
        type="button"
        role="switch"
        aria-label="Call logging"
        aria-checked={enabled}
        disabled={busy}
        onClick={() => void toggle()}
      >
        <strong className={css.info}>Call logging</strong>
        {enabled ? "On" : "Off"}
        <span aria-hidden="true" className={css.toggle} />
      </button>
      {health.state === "on" && (
        <p>
          {health.sim === "ask"
            ? "Work SIM not selected"
            : "Work SIM · " +
              (health.sim === "chosen"
                ? line || "Selected"
                : health.sims[0]?.label || "Single SIM")}{" "}
          · {lastChecked(health.lastCheckedAt, now)}
        </p>
      )}
      {paused && <HistoryLine health={health} />}
      <p className={css.sub}>
        {enabled
          ? "Turn off to stop checks on this phone. Saved calls stay on your leads."
          : "Log calls by hand from a lead."}
      </p>
      {failed && <p role="alert">Couldn’t turn off call logging. Try again.</p>}
    </section>
  );
}
