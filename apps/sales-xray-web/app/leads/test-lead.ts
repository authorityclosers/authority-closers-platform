"use client";

import { useRef } from "react";

import { markTestLead, useTestCompanies } from "../companies/my-companies";
import { notify } from "../notice-center";
import { useWorkspaceAccess } from "../workspace-access";
import { readLead, type LeadDetail } from "./leads-client";

/**
 * Says of one lead that it is a real one, or a test, for whoever manages leads
 * (lead_desk/practice_leads.py). A test lead counts nowhere. In a test company
 * every lead is one, so there is nothing to say. Null: not offered here.
 */
export function useTestLead(
  detail: LeadDetail | null,
  onChanged: (next: LeadDetail) => void,
): { words: string; press: () => void } | null {
  const sender = useWorkspaceAccess()?.context ?? null;
  const tests = useTestCompanies(false);
  const sending = useRef(false);
  if (!detail?.can_assign || !sender || tests.has(sender.tenantId)) return null;
  const { lead_id: id, name, test_data: test } = detail.lead;
  const change = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      const said = await markTestLead(id, !test, sender);
      notify({
        id: "test-lead",
        tone: "success",
        title: said.test ? `${name} is a test lead` : `${name} is a real lead`,
      });
      onChanged(
        await readLead(id).catch(() => ({
          ...detail,
          lead: { ...detail.lead, test_data: said.test },
        })),
      );
    } catch (error) {
      notify({
        id: "test-lead",
        tone: "error",
        title: "Not changed",
        message:
          error instanceof Error && error.message
            ? error.message
            : "Try again in a moment.",
      });
    }
    sending.current = false;
  };
  return {
    words: test ? "This is a real lead" : "This is a test lead",
    press: () => void change(),
  };
}
