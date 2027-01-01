"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { requestWorkspace } from "../call-ownership";
import {
  openCompanyCallSetup,
  phoneHistory,
  setupOpen,
  turnCallLog,
} from "../leads/native-phone";
import { useAppRouter } from "../shell/app-router";
import css from "../calls/company-calls.module.css";
import { Sheet } from "../ui/sheet";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import {
  HEALTH,
  type Health,
  usePhoneHealth,
  usePhoneIdentity,
} from "./company-health";

const stopNote =
  "Turning this off stops checks and discards calls waiting on this phone. Calls already saved on your leads stay there.";

/** Consent, verified company name and SIM selection belong to the phone. */
function useNativeSetup() {
  const [opening, setOpening] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  async function begin(choose = false) {
    if (opening) return;
    setOpening(true);
    setUnavailable(false);
    try {
      if (choose) {
        if ((await phoneHistory("chooseSim")) === false) throw Error();
      } else {
        const result = await openCompanyCallSetup();
        if ("error" in result) throw Error();
      }
      window.dispatchEvent(new Event(HEALTH));
    } catch {
      setUnavailable(true);
    } finally {
      setOpening(false);
    }
  }
  return { begin, opening, unavailable };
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
  const { begin, opening, unavailable } = useNativeSetup();
  if (!identity) return null;
  async function stop() {
    if (busy || !identity) return;
    setBusy(true);
    const result = await turnCallLog(false, "");
    setBusy(false);
    if ("error" in result || result.status.on) {
      setFailed(true);
      return;
    }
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
  if (health.state === "off" || health.sim === "ask") {
    const choose = health.state === "on";
    return (
      <div className={css.section}>
        <span>
          {choose
            ? "Call logging paused. Choose your work SIM on this phone."
            : "Log calls by hand from a lead."}
        </span>
        <Button
          variant={choose ? "secondary" : "primary"}
          disabled={opening}
          onClick={() => void begin(choose)}
        >
          {choose ? "Choose work SIM" : "Set up call logging"}
        </Button>
        {unavailable && (
          <span role="alert">
            Couldn’t open setup. Check your connection and try again.
          </span>
        )}
      </div>
    );
  }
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
        <p>{stopNote}</p>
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
  return identity && health ? <Logging key={identity} health={health} /> : null;
}

function Logging({ health }: { health: Health }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const now = useClock();
  const { begin, opening, unavailable } = useNativeSetup();
  const enabled = health.state !== "off";
  const paused = enabled && (health.state !== "on" || health.sim === "ask");
  async function toggle() {
    if (busy) return;
    if (!enabled) {
      await begin();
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
        disabled={busy || opening}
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
            : health.sim === "chosen"
              ? "Work SIM · Selected"
              : "Work SIM · Single SIM"}{" "}
          · {lastChecked(health.lastCheckedAt, now)}
        </p>
      )}
      {paused && <HistoryLine health={health} />}
      <p className={css.sub}>
        {enabled ? stopNote : "Log calls by hand from a lead."}
      </p>
      {unavailable && <p role="alert">Couldn’t open setup. Try again.</p>}
      {failed && <p role="alert">Couldn’t turn off call logging. Try again.</p>}
    </section>
  );
}
