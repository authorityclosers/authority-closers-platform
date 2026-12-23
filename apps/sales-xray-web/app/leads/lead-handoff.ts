/**
 * A lead to open on the Leads page, handed over from another page: one added
 * from the + sheet, Home's "Call <name>", or a call on Calls. The page hands
 * its id over here, then moves to Leads. Leads already open takes it from the
 * event; Leads that opens next takes it once on arrival. Ids only, in memory:
 * nothing reaches the address bar or storage.
 */

export const LEAD_ADDED_EVENT = "sx:lead-added";

/**
 * What the button that hands a lead over showed of it. Home opens on what this
 * device kept, so its lead may have moved on since: it dials by itself, or
 * asks how the call went, only while this still holds, and else just opens.
 */
export type LeadShown = {
  /** The lead's version. */
  revision?: number;
  /** When the call was made that its question is about. */
  calledAt?: string;
};

/** `at`: the line of its history to show, such as the call tapped on Calls;
 *  `round`: start a calling round at this lead (its card first); `log`: open
 *  it on its after-call question (Home's Finish row); `back`: its Back returns
 *  to the page that handed it over (Calls; Redmi QA R2, 10 Nov 2026), `from`:
 *  that page's path, for its tab and the lead's Back (batch 6, 13 Nov 2026). */
export type HandedLead = LeadShown & {
  leadId: string;
  call: boolean;
  at?: string | null;
  round?: boolean;
  log?: boolean;
  back?: boolean;
  from?: string;
};

let waiting: HandedLead | null = null;

/** `call`: open it ready to call, as Start calling does. */
export function handOverLead(
  leadId: string,
  call = false,
  at: string | null = null,
  back = false,
) {
  waiting = {
    leadId,
    call,
    ...(at ? { at } : {}),
    ...(back
      ? {
          back,
          ...(typeof window !== "undefined"
            ? { from: window.location.pathname }
            : {}),
        }
      : {}),
  };
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent<HandedLead>(LEAD_ADDED_EVENT, { detail: waiting }),
    );
}

/** Open this lead ready to call, as its Call button showed it. */
export function handOverCall(lead: { lead_id: string; revision: number }) {
  waiting = { leadId: lead.lead_id, call: true, revision: lead.revision };
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent<HandedLead>(LEAD_ADDED_EVENT, { detail: waiting }),
    );
}

/**
 * Start a calling round on Leads at this lead, as Leads' own Start Cold
 * Calling does: its card first, with Call and Skip, and nothing dials until
 * Call (phone personas ph2-33, 1 Nov 2026: Home's Start cold calling opened
 * the dialer at once, and backing out left a phantom call).
 */
export function handOverRound(leadId: string) {
  waiting = { leadId, call: false, round: true };
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent<HandedLead>(LEAD_ADDED_EVENT, { detail: waiting }),
    );
}

/** Open this lead on its after-call question, as Leads' own Finish row does
 *  (teardown 3: Home's Finish row, 1 Nov 2026). */
export function handOverAnswer(leadId: string, calledAt?: string) {
  waiting = {
    leadId,
    call: false,
    log: true,
    ...(calledAt ? { calledAt } : {}),
  };
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent<HandedLead>(LEAD_ADDED_EVENT, { detail: waiting }),
    );
}

/** The lead waiting to open, once; null after it has been taken. */
export function takeHandedLead(): HandedLead | null {
  const handed = waiting;
  waiting = null;
  return handed;
}
