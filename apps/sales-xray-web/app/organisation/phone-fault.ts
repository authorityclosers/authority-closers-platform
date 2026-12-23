/**
 * What is wrong with one seller's phone, and what to do about exactly that:
 * the manager's help sheet and the steps to send. A phone never set up has no
 * fault: it gets the whole setup. Pure. No word names a phone system, since
 * the iPhone app shows these too.
 */
import type { CaptureTeamRow } from "../capture-setup/capture-setup-client";

export type PhoneFault = Readonly<{
  /** The fault in a few words, as a sentence: "Its recordings folder is no longer allowed." */
  what: string;
  /** What to do on that phone, after opening Sales XRay. */
  steps: readonly string[];
}>;

const SETUP = "Settings, Selling, Phone setup, then Set up.";
const TEST = "Place the 10-second test call.";

const FAULTS: Record<string, PhoneFault> = {
  folder_access_lost: {
    what: "Its recordings folder is no longer allowed.",
    steps: [SETUP, "Choose the recordings folder again and allow it."],
  },
  call_permission_lost: {
    what: "Call history is no longer allowed.",
    steps: [SETUP, "Allow call history again."],
  },
  needs_folder: {
    what: "Its recordings folder isn't chosen yet.",
    steps: [SETUP, "Choose the recordings folder and allow it."],
  },
  wrong_folder: {
    what: "The chosen folder holds no call recordings.",
    steps: [SETUP, "Choose the folder where the Phone app saves recordings."],
  },
  recorder_off: {
    what: "The Phone app doesn't record calls.",
    steps: [
      "In the Phone app's settings, turn on call recording for all calls.",
      TEST,
    ],
  },
  no_recordings: {
    what: "No recordings were found after its calls.",
    steps: [
      "In the Phone app's settings, check that all calls are recorded.",
      TEST,
    ],
  },
  dialer_changed: {
    what: "Calls now go through another Phone app.",
    steps: [
      "In the phone's settings, make the Phone app that recorded before the default again.",
      TEST,
    ],
  },
  third_party_dialer: {
    what: "This Phone app doesn't save recordings.",
    steps: [
      "In the phone's settings, make the phone's own Phone app the default.",
      TEST,
    ],
  },
  private_dialer: {
    what: "Its Phone app keeps recordings to itself.",
    steps: ["After a call, share its recording from the Phone app here."],
  },
  no_recorder: {
    what: "This phone has no call recorder.",
    steps: ["After a call, upload its recording on the lead."],
  },
  uploads_off: {
    what: "Uploads are off.",
    steps: ["Settings, Call uploads, then Turn uploads on."],
  },
};

const STALE: PhoneFault = {
  what: "It hasn't reported for a day.",
  steps: ["Keep it open for a minute with the internet on."],
};

const LOGGING: PhoneFault = {
  what: "Call logging is off.",
  steps: ["Settings, Selling, then turn on Log work calls."],
};

/** The phone that needs help, by name, and its fault; null: the whole setup. */
export function phoneFault(
  row: CaptureTeamRow,
): (PhoneFault & { phone: string | null }) | null {
  if (row.state !== "set_up" && row.state !== "recording_off") return null;
  const device = row.devices?.find(
    ({ capture_health: health }) =>
      health && (health.stale || health.state !== "ready"),
  );
  const health = device?.capture_health;
  const fault = health
    ? health.stale
      ? STALE
      : FAULTS[health.cause]
    : row.call_log_off
      ? LOGGING
      : null;
  if (!fault) return null;
  return { ...fault, phone: health ? device.name : (row.call_log_off ?? null) };
}

/** "Karan's Redmi 13", or "Karan's phone" while it has no name. */
export const whosePhone = (first: string, phone: string | null) =>
  `${first}'s ${phone?.trim() || "phone"}`;

/** The same steps as a message to the seller. */
export function faultMessage(
  fault: PhoneFault & { phone: string | null },
): string {
  return [
    `Your calls aren't reaching Sales XRay from your ${fault.phone?.trim() || "phone"}. ${fault.what}`,
    ...["Open Sales XRay.", ...fault.steps].map(
      (step, at) => `${at + 1}. ${step}`,
    ),
  ].join("\n");
}
