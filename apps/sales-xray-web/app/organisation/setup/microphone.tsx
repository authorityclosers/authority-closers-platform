"use client";
import { Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useIPhoneApp } from "../../in-app-client";
import { inPhoneApp } from "../../leads/native-phone";
import { PhoneSetupPanel } from "../../settings/phone-panel";
import { PhoneFold } from "../../settings/phone-rows";
import styles from "./setup.module.css";

type State =
  | "check"
  | "prompt"
  | "granted"
  | "denied"
  | "missing"
  | "busy"
  | "insecure"
  | "unavailable";
/** In the iPhone app the question is the iPhone's, not a browser's. */
const IPHONE_WORDS: Partial<Record<State, string>> = {
  check: "Check microphone access on this iPhone.",
  prompt: "Allow the microphone when your iPhone asks.",
  busy: "Choose Allow when your iPhone asks.",
  denied:
    "Open Sales XRay in your iPhone’s Settings, allow Microphone, then check again.",
  missing: "No microphone found.",
  unavailable: "Close any app using the microphone, then try again.",
};

/** What the row says beside its name: only what is settled. */
const SHORT: Partial<Record<State, string>> = {
  granted: "Allowed",
  denied: "Blocked",
  missing: "Not found",
};

export function MicrophoneAccess({
  row = false,
}: {
  /** One of a phone's Settings rows; it opens under itself. */
  row?: boolean;
} = {}) {
  const [state, setState] = useState<State>("check");
  const iPhone = useIPhoneApp();
  const [native] = useState(() => inPhoneApp());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (!window.isSecureContext)
      queueMicrotask(() => {
        if (alive.current) setState("insecure");
      });
    else if (!navigator.mediaDevices?.getUserMedia)
      queueMicrotask(() => {
        if (alive.current) setState("unavailable");
      });
    else if (navigator.permissions?.query) {
      let permission: PermissionStatus | undefined;
      const update = () => {
        if (alive.current && permission) setState(permission.state);
      };
      navigator.permissions
        .query({ name: "microphone" as PermissionName })
        .then((next) => {
          if (!alive.current) return;
          permission = next;
          update();
          permission.addEventListener("change", update);
        })
        .catch(() => {
          if (alive.current) setState("prompt");
        });
      return () => {
        alive.current = false;
        permission?.removeEventListener("change", update);
      };
    } else
      queueMicrotask(() => {
        if (alive.current) setState("prompt");
      });
    return () => {
      alive.current = false;
    };
  }, []);
  const request = async () => {
    setState("busy");
    try {
      const permission = navigator.permissions?.query
        ? await navigator.permissions
            .query({ name: "microphone" as PermissionName })
            .catch(() => null)
        : null;
      if (!alive.current) return;
      if (permission?.state === "denied") {
        setState("denied");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      if (alive.current) setState("granted");
    } catch (reason) {
      const name = reason instanceof DOMException ? reason.name : "";
      if (alive.current)
        setState(
          name === "NotAllowedError"
            ? "denied"
            : name === "NotFoundError"
              ? "missing"
              : "unavailable",
        );
    }
  };
  const words: Record<State, string> = {
    check: "Check microphone access before recording in this browser.",
    prompt: "Allow microphone access when your browser asks.",
    busy: "Choose Allow in your browser’s microphone question.",
    granted: "Microphone allowed. The check has stopped listening.",
    denied:
      "Open this site’s permissions beside the address, allow Microphone, then check again. On Windows, also allow microphone access for desktop apps in Settings → Privacy & security.",
    missing: "No microphone found. Connect one, then check again.",
    insecure: "Open Sales XRay over HTTPS to allow microphone access.",
    unavailable:
      "Close any app using your microphone and check browser and computer permissions, then try again.",
  };
  if (row)
    return (
      <PhoneFold
        icon={Mic}
        tone="calls"
        title="Microphone"
        value={SHORT[state]}
        wants={state === "denied" || state === "missing"}
      >
        <p className={styles.help} role="status">
          {(iPhone && IPHONE_WORDS[state]) || words[state]}
        </p>
        <button
          data-sx-feature="org_setup_check_microphone"
          type="button"
          className={styles.button}
          disabled={state === "busy" || state === "insecure"}
          onClick={() => void request()}
        >
          Check microphone
        </button>
      </PhoneFold>
    );
  return (
    <details className={styles.details}>
      <summary data-sx-feature="org_setup_microphone_access">
        <Mic size={18} aria-hidden="true" />
        Microphone access
      </summary>
      <div className={styles.card}>
        <p className={styles.help} role="status">
          {(iPhone && IPHONE_WORDS[state]) || words[state]}
        </p>
        <button
          data-sx-feature="org_setup_check_microphone"
          className={styles.button}
          disabled={state === "busy" || state === "insecure"}
          onClick={() => void request()}
        >
          Check microphone
        </button>
        <p className={styles.help}>
          {iPhone
            ? "Used when you speak a question to Ask Dipak or record a voice note."
            : "This allows browser recording. Android call logging and recording need the phone app’s setup and Android permissions; Meta approval does not control microphone access."}
        </p>
        {native ? <PhoneSetupPanel /> : null}
      </div>
    </details>
  );
}

/** The microphone check in a card of its own (Apps & devices, v1.96). */
export function MicrophoneCard() {
  return (
    <div className={styles.more}>
      <MicrophoneAccess />
    </div>
  );
}
