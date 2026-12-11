"use client";

import { useEffect, useState } from "react";
import { readBadge, type Badge } from "../../../leads/badge-client";
import { useWorkspaceAccess } from "../../../workspace-access";
import { OLDER_CHANGED } from "./older-client";

export function useFreshBadge(live: boolean) {
  const access = useWorkspaceAccess();
  const tenant = access?.context?.tenantId;
  const person = access?.context?.personId;
  const identity = live && tenant && person ? `${tenant}:${person}` : null;
  const [saved, setSaved] = useState<{ identity: string; badge: Badge } | null>(
    null,
  );
  useEffect(() => {
    if (!identity) return;
    let request: AbortController | null = null;
    const refresh = () => {
      if (document.hidden) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void readBadge(controller.signal, true).then((badge) => {
        if (!controller.signal.aborted && badge && badge !== "off")
          setSaved({ identity, badge });
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 120_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(OLDER_CHANGED, refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(OLDER_CHANGED, refresh);
    };
  }, [identity]);
  const badge = saved?.identity === identity ? saved.badge : null;
  const late = badge?.overdue ?? 0;
  return { late, due: Math.max(late, badge?.to_call ?? 0) };
}
