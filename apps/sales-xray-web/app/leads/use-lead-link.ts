"use client";

import { useCallback, type MouseEvent } from "react";

import { useAppRouter } from "../shell/app-router";
import { plainTap } from "../shell/step-back";
import { handOverLead } from "./lead-handoff";

/**
 * A link to a lead from another page. Its address names the lead, for a new tab
 * or a copied link. A plain tap hands the lead over (lead-handoff.ts): Leads
 * opens it also where it is there from before, and the lead's Back comes back
 * to this page.
 */
export function useLeadLink() {
  const router = useAppRouter();
  return useCallback(
    (leadId: string, call = false) => ({
      href: `/leads#lead=${encodeURIComponent(leadId)}${call ? "&call=1" : ""}`,
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (!router || !plainTap(event)) return;
        event.preventDefault();
        handOverLead(leadId, call, null, true);
        router.push("/leads");
      },
    }),
    [router],
  );
}
