/**
 * The "Connect WhatsApp" page's calls (/v1/lead-desk/whatsapp/setup): what is
 * set up on each number, the next step, and what to do about each refusal. The
 * server keeps all of it, so the page can close at any moment and go on later.
 */
import { START_URL, waCall } from "../leads/whatsapp-client";

export const CONNECT_PAGE = "/settings/apps/whatsapp/connect";
/** Meta's window: the number stays on the phone's Business app, or a new one. */
export const startUrl = (onApp: boolean) =>
  onApp ? `${START_URL}?business_app=1` : START_URL;

/** Why it stopped, and the one way on. */
export type Way = {
  key: string;
  title: string;
  why: string;
  fix: string;
  do: "again" | "connect" | "pin" | "open" | "ask" | "wait";
  action: string;
  url?: string | null;
};
export type StepKey = "number" | "messages" | "templates" | "payment";
export type SetupStep = {
  key: StepKey;
  title: string;
  state: "done" | "now" | "wait" | "stuck";
  words: string;
  way?: Way | null;
  /** Meta's own advice. */
  said?: string | null;
  until?: string | null;
};
export type SetupNumber = {
  id: string;
  displayNumber: string;
  verifiedName?: string | null;
  /** It stays on the phone's WhatsApp Business app too. */
  onApp: boolean;
  /** Messages go in and out. */
  ready: boolean;
  /** Seconds until the next step; null when nothing happens by itself. */
  nextIn?: number | null;
  /** Empty for a number connected before there were steps. */
  steps: SetupStep[];
  hello?: {
    link?: string | null;
    state: "none" | "answering" | "sent" | "delivered" | "failed";
    words: string;
  } | null;
};
export type Setup = {
  /** This company can connect its number by itself. */
  open: boolean;
  numbers: SetupNumber[];
  /** What Meta's window may have said, to look through. */
  refusals: Way[];
  /** The rarer ones, for when Meta names one itself. */
  others: Way[];
};

export async function readSetup(signal?: AbortSignal): Promise<Setup> {
  const setup = await waCall<Setup>("/whatsapp/setup", { signal });
  return {
    open: setup?.open === true,
    numbers: Array.isArray(setup?.numbers) ? setup.numbers : [],
    refusals: Array.isArray(setup?.refusals) ? setup.refusals : [],
    others: Array.isArray(setup?.others) ? setup.others : [],
  };
}

/** The next step, or one of them once more. */
export const doStep = (
  id: string,
  body: { again?: StepKey; pin?: string } = {},
  signal?: AbortSignal,
) =>
  waCall<SetupNumber>(`/whatsapp/numbers/${id}/setup`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });

/** How the trip to Meta ended, as the address says it. */
export type Return = {
  connected: boolean;
  error: string | null;
  why: string | null;
};

export function readTrip(search: string): Return | null {
  const params = new URLSearchParams(search);
  const connected = params.get("connected") === "whatsapp";
  const error = params.get("connect_error");
  if (!connected && !error) return null;
  return { connected, error: connected ? null : error, why: params.get("why") };
}

const STOPPED: Record<string, Way> = {
  cancelled: {
    key: "cancelled",
    title: "You stopped before the end",
    why: "Nothing was connected.",
    fix: "Connect again when you’re ready. Meta’s window has to be done to the last step.",
    do: "connect",
    action: "Connect again",
  },
  in_use: {
    key: "in_use",
    title: "The number is in use here",
    why: "This number is connected to another company in Sales XRay.",
    fix: "Disconnect it there first, or connect another number.",
    do: "connect",
    action: "Connect again",
  },
  no_numbers: {
    key: "no_numbers",
    title: "No number came with it",
    why: "Meta’s window ended before a number was chosen.",
    fix: "Connect again and go on until it says it is finished.",
    do: "connect",
    action: "Connect again",
  },
  failed: {
    key: "failed",
    title: "It didn’t work this time",
    why: "The connection to Meta broke off.",
    fix: "Connect again. What you already did at Meta is kept.",
    do: "connect",
    action: "Connect again",
  },
};

/** What to say about a trip that brought nothing. */
export function stopOf(trip: Return | null, refusals: readonly Way[]) {
  if (!trip?.error) return null;
  return (
    refusals.find((way) => way.key === trip.why) ??
    STOPPED[trip.error] ??
    STOPPED.failed
  );
}

const CODES: Record<string, string> = {
  taken: "in_use",
  nonumbers: "no_numbers",
};
const PLAIN = new Set(["cancelled", "failed", "in_use", "no_numbers"]);

/** The same address the browser's way back has, for the phone app's. */
export function tripSearch(result: string): string {
  if (result === "connected") return "?connected=whatsapp";
  const code = CODES[result] ?? result;
  return PLAIN.has(code)
    ? `?connect_error=${code}`
    : `?connect_error=failed&why=${encodeURIComponent(code)}`;
}
