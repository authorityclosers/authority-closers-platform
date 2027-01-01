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
import { phoneHistory, setupOpen, turnCallLog } from "../leads/native-phone";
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
  if (!identity || !health) return null;
  return <Start key={identity} identity={identity} health={health} />;
}

function Start({ identity, health }: { identity: string; health: Health }) {
  const [open, setOpen] = useState(
    () => health.state === "off" && !seen(identity),
  );
  const [skipSim, setSkipSim] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sim, setSim] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const ask = health.sim === "ask";
  const pick = ask && health.state === "on";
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
    if (busy || (ask && !health.sims.some((s) => s.id === sim))) return;
    setBusy(true);
    setFailed(false);
    try {
      if (pick && (await phoneHistory("chooseSim", sim)) === false)
        throw Error();
      if (!pick) {
        const outcome = await turnCallLog(true, ask ? sim : "");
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
      <div className={styles.body}>
        <h1 className={styles.title} id="history-title">
          {pick
            ? "Which SIM is for work?"
            : "Save work calls to leads automatically?"}
        </h1>
        {!pick && (
          <>
            <p className={styles.line}>
              Sales XRay checks numbers in your call history on this phone for
              matches with your company’s leads, even in the background.
            </p>
            <div className={css.card}>
              <div className={css.item}>
                <strong className={css.label}>
                  <BookUser size={20} />
                  Saved to the lead
                </strong>
                <p className={styles.line}>
                  Only calls with your company’s leads are saved. This includes
                  the number, when the call happened, who called whom and how
                  long it lasted.
                </p>
              </div>
              <div className={css.item}>
                <strong className={css.label}>
                  <ShieldCheck size={20} />
                  Stays on your phone
                </strong>
                <p className={styles.line}>
                  Other calls stay on this phone. Their numbers stay here too.
                </p>
              </div>
              <div className={css.item}>
                <strong className={css.label}>
                  <CardSim size={20} />
                  Work SIM only
                </strong>
                <p className={styles.line}>
                  If you have two SIMs, choose your work SIM after Android asks.
                </p>
              </div>
            </div>
            <p className={styles.line}>
              Switch this off on Home under Call history. You can log calls by
              hand from a lead.
            </p>
          </>
        )}
        {pick && !health.sims.length && (
          <p className={styles.line}>
            Make a call on your work SIM first, then come back to choose it.
          </p>
        )}
        {ask && (
          <div role="group" aria-label="Work SIM">
            {!pick && <h2 className={styles.line}>Which SIM is for work?</h2>}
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
          disabled={busy || (ask && !sim)}
          onClick={() => void allow()}
        >
          {pick ? "Use work SIM" : "Allow call history"}{" "}
          <ArrowRight size={18} />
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

export function HistoryLine({ health }: { health: Health }) {
  const access = useWorkspaceAccess();
  const router = useAppRouter();
  const [now, setNow] = useState(() => Date.now());
  const [sheet, setSheet] = useState<"stop" | "switch" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const identity = usePhoneIdentity();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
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
  if (health.state === "paused_other_company")
    return (
      <>
        <p>
          Call history paused. Return to the company you set it up for.{" "}
          <Button onClick={() => setSheet("switch")}>Switch company</Button>
        </p>
        <Sheet
          open={sheet === "switch"}
          onClose={() => setSheet(null)}
          title="Switch company"
        >
          {access?.workspaces
            ?.filter(
              (w) =>
                w.kind === "organisation" &&
                w.tenant_id !== access.context?.tenantId,
            )
            .map((w) => (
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
  return (
    <>
      <span>
        <RefreshCw size={14} aria-hidden="true" />{" "}
        {lastChecked(health.lastCheckedAt, now)}
        {health.waiting > 0 && " · " + health.waiting + " waiting"}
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
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await phoneHistory("checkCallsNow");
              setSheet(null);
              window.dispatchEvent(new Event(HEALTH));
            } catch {
              setFailed(true);
            } finally {
              setBusy(false);
            }
          }}
        >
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
  return health ? <HistoryLine key={identity} health={health} /> : null;
}
