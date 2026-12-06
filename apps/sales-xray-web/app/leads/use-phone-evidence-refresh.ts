"use client";

import { useEffect, useRef } from "react";
import { inPhoneApp, onPhoneSignal } from "./native-phone";

/** Manual attachment changes are scoped to the open lead in browsers and the phone app. */
export function notifyLeadEvidenceChanged(leadId: string) {
  window.dispatchEvent(
    new CustomEvent("sx-lead-evidence", { detail: { leadId } }),
  );
}

/** Native evidence can arrive after the browser's first call row; read it again when it does. */
export function usePhoneEvidenceRefresh(
  leadId: string | null,
  refresh: (signal: AbortSignal) => void,
) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    if (!leadId) return;
    let stopped = false;
    let pending = false;
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      if (document.visibilityState === "hidden") {
        pending = true;
        return;
      }
      pending = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!stopped) {
          controller.abort();
          controller = new AbortController();
          latest.current(controller.signal);
        }
      }, 150);
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ leadId?: string }>).detail?.leadId === leadId)
        read();
    };
    window.addEventListener("sx-lead-evidence", changed);
    const phone = inPhoneApp();
    const stop = phone
      ? onPhoneSignal((event) => {
          if (event === "calls" || event === "resume") read();
        })
      : () => undefined;
    const visible = () => {
      if (phone || pending) read();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      stop();
      window.removeEventListener("sx-lead-evidence", changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [leadId]);
}
