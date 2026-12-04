"use client";

import { useEffect, useRef } from "react";
import { inPhoneApp, onPhoneSignal } from "./native-phone";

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
    if (!leadId || !inPhoneApp()) return;
    let stopped = false;
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!stopped) {
          controller.abort();
          controller = new AbortController();
          latest.current(controller.signal);
        }
      }, 150);
    };
    const stop = onPhoneSignal((event) => {
      if (event === "calls" || event === "resume") read();
    });
    document.addEventListener("visibilitychange", read);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      stop();
      document.removeEventListener("visibilitychange", read);
    };
  }, [leadId]);
}
