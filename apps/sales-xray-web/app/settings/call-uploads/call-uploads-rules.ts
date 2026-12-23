/**
 * Settings → This phone → Call uploads (SX-AUTOUPLOAD, owner 25 Nov 2026: "auto upload is not working for any of
 * the people who are using it currently ... fix that feature"). One glance says whether this phone's lead calls go
 * up by themselves, and each problem has one tap. Judged design: call-uploads round 1, U1 v01-2 (status first).
 * Pure, so every state is tested without a phone.
 */
import type {
  AutoCaptureItem,
  AutoCaptureStatus,
  SetupStatus,
} from "../../leads/native-phone";

export type Where = "android" | "iphone" | "web";

export type Tone = "ok" | "attention" | "off" | "blocked";

/** What the top card says, and the one thing to tap (if any). */
export type Headline = Readonly<{
  tone: Tone;
  title: string;
  line: string;
  action:
    | "turn_on"
    | "agree"
    | "notices"
    | "calls"
    | "folder"
    | "recorder"
    | "share_help"
    | "upload"
    | "open_app"
    | "again"
    | "battery"
    | "profile"
    | null;
}>;

const MIN = 60_000;
const HOUR = 60 * MIN;

/** "just now", "4 min ago", "3 h ago", "yesterday", "2 days ago". */
export function agoText(at: number, now: number): string {
  const gap = Math.max(0, now - at);
  if (gap < MIN) return "just now";
  if (gap < HOUR) return `${Math.floor(gap / MIN)} min ago`;
  if (gap < 24 * HOUR) return `${Math.floor(gap / HOUR)} h ago`;
  const days = Math.floor(gap / (24 * HOUR));
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** An app build without call history has no automatic uploads: its calls are uploaded by hand. */
export function withoutCallHistory(status: AutoCaptureStatus): boolean {
  return !status.supported || status.callLogSupported === false;
}

/** What automatic uploads need on this phone, the first one missing first. */
export type Gap = "notices" | "calls" | "folder";

/** Phone setup's own screen for what is missing: it says what Android will ask, then asks. */
export const GAP_STEP = {
  notices: "alerts",
  calls: "call_log",
  folder: "recordings",
} as const satisfies Record<Gap, string>;

/**
 * Uploads run only with notices (the 60-second Undo), call history (which call a recording is) and the phone's
 * recordings. Newer apps say each one; for older ones the phone's own checklist does.
 */
export function gapHere(
  status: AutoCaptureStatus | null,
  setup: SetupStatus | null,
): Gap | null {
  const checks = setup?.checks;
  if (
    status?.notices === false ||
    checks?.notifications === false ||
    status?.health === "notices"
  )
    return "notices";
  if (
    !(status && withoutCallHistory(status)) &&
    (status?.callLogMatch === false || status?.health === "calls")
  )
    return "calls";
  if (status?.recordings === false || checks?.recordings === false)
    return "folder";
  return null;
}

/** This phone's lead calls go up by themselves now: the switch is on, nothing holds them and nothing is missing. */
export function uploadsByItself(status: AutoCaptureStatus | null): boolean {
  return (
    status?.on === true &&
    (status.health ?? "ok") === "ok" &&
    !withoutCallHistory(status) &&
    !gapHere(status, null)
  );
}

/** Holds a seller can fix with Retry here; the rest go by themselves or need the lead. */
const RETRYABLE = new Set(["review", "access", "folder", "network", "other"]);
/** The server did not take these by itself; the seller's own tap puts them on their lead. */
const BY_HAND = new Set(["hours", "before_lead", "no_lead", "pick", "refused"]);

export function canRetry(item: AutoCaptureItem): boolean {
  return item.state === "held" && !!item.id && RETRYABLE.has(item.hold ?? "");
}

/** The one tap a call that didn't upload has here: Retry, or Upload by the seller's own choice. */
export function rowTap(item: AutoCaptureItem): "Retry" | "Upload" | null {
  if (canRetry(item)) return "Retry";
  return item.state === "held" && !!item.id && BY_HAND.has(item.hold ?? "")
    ? "Upload"
    : null;
}

/** Why one held call waits, in a few words. */
export function holdWords(hold: string | undefined): string {
  switch (hold) {
    case "terms":
      return "Waiting for you to agree to the new upload terms";
    case "consent":
      return "Automatic analysis is off";
    case "notices":
      return "Upload notices are blocked";
    case "calls":
      return "Call history is not allowed";
    case "signed_out":
      return "This phone was signed out";
    case "profile":
      return "Add your name and phone in Profile";
    case "allowance":
      return "Call minutes used up";
    case "workspace":
      return "Waiting for your organisation workspace";
    case "folder":
      return "Sales XRay can't read the recording any more";
    case "network":
      return "Your phone held back the upload";
    case "expired":
      return "Too old to upload by itself: add it on the lead";
    case "access":
      return "The server said not now; tries again hourly";
    case "hours":
      return "Outside work hours";
    case "before_lead":
      return "Made before this lead was added";
    case "no_lead":
      return "No owner, or two leads share this number";
    case "pick":
      return "Not clear which call this recording is";
    case "refused":
      return "Not accepted by the server";
    default:
      return "Didn't upload";
  }
}

export type Counts = Readonly<{
  today: number;
  waiting: AutoCaptureItem[];
  failed: AutoCaptureItem[];
}>;

function startOfIndiaDay(now: number): number {
  const ist = 5.5 * HOUR;
  return Math.floor((now + ist) / (24 * HOUR)) * 24 * HOUR - ist;
}

/** Uploaded today (India day), on the way, and held: rows that add up to the figures above them. */
export function counts(items: readonly AutoCaptureItem[], now: number): Counts {
  const since = startOfIndiaDay(now);
  const sent = new Set(["analysing", "report_ready", "received"]);
  return {
    today: items.filter(
      (item) => sent.has(item.state) && (item.uploadedAt ?? 0) >= since,
    ).length,
    waiting: items
      .filter((item) => item.state === "waiting" || item.state === "uploading")
      .sort((a, b) => (b.stamp ?? 0) - (a.stamp ?? 0)),
    failed: items
      .filter((item) => item.state === "held")
      .sort((a, b) => (b.stamp ?? 0) - (a.stamp ?? 0)),
  };
}

/** What to say while it is missing. */
export const GAPS: Readonly<
  Record<Gap, Readonly<{ title: string; line: string }>>
> = {
  notices: {
    title: "Allow upload notices",
    line: "Each call shows a notice with 60 seconds to Undo. Calls wait until notices are allowed.",
  },
  calls: {
    title: "Allow call history",
    line: "It tells Sales XRay which lead a recording belongs to. Calls wait until it is allowed.",
  },
  folder: {
    title: "Sales XRay can't read your recordings",
    line: "Allow recordings, or choose the folder your Phone app saves them in. Calls wait until then.",
  },
};

/**
 * The top card. Order: things that make uploads impossible here (iPhone, a web browser, Google's Phone app, an app
 * build without call history, recording off), then uploads off, then what the phone does not allow, then a hold that
 * needs the seller. "Uploading by itself" is said only when the switch, notices, call history and the recordings are
 * all there.
 */
export function headline(
  where: Where,
  status: AutoCaptureStatus | null,
  setup: SetupStatus | null,
  now: number,
): Headline {
  if (where === "iphone")
    return {
      tone: "blocked",
      title: "iPhone can't send calls by itself",
      line: "Apple lets no app read call recordings. Save the call's recording to Files, then upload it here; it reaches the lead and is analysed.",
      action: "upload",
    };
  // In the app its seller has the app already: a slow phone is asked again.
  if (where === "android" && !status)
    return {
      tone: "blocked",
      title: "Your phone didn't answer in time",
      line: "Try again. If it stays like this, update Sales XRay from Google Play.",
      action: "again",
    };
  if (where === "web" || !status)
    return {
      tone: "blocked",
      title: "Calls upload from the Android app",
      line: "Open Sales XRay on your Android phone; it sends your lead calls by itself.",
      action: "open_app",
    };
  if (setup?.recorder?.kind === "private")
    return {
      tone: "blocked",
      title: "Your Phone app keeps recordings to itself",
      line: `${setup.recorder.dialerLabel || "Google's Phone app"} saves call recordings where no other app can read them, so nothing can send them by itself. Share each call's recording to Sales XRay from the Phone app instead.`,
      action: "share_help",
    };
  // Nothing here to allow, so the way that works is the one offered.
  if (withoutCallHistory(status))
    return {
      tone: "blocked",
      title: "This version of the app can't send calls by itself",
      line: "It has no call history, so it can't tell which lead a recording belongs to. Upload the call's recording here; it reaches the lead and is analysed.",
      action: "upload",
    };
  if (setup?.recorder && setup.recorder.recording === "off")
    return {
      tone: "attention",
      title: "Your phone isn't recording calls",
      line: "Turn on call recording in your Phone app's settings; calls then upload by themselves.",
      action: "recorder",
    };
  const health = status.health ?? (status.on ? "ok" : "off");
  if (!status.on) {
    if (health === "consent" || health === "terms")
      return {
        tone: "off",
        title: "Agree to the new upload terms",
        line: "Uploads stopped when Sales XRay's upload terms changed. Agree and your calls upload by themselves again.",
        action: "agree",
      };
    if (health === "notices")
      return {
        tone: "off",
        title: "Allow upload notices",
        line: "Each call shows a notice with 60 seconds to Undo. Allow notices, then turn uploads on.",
        action: "notices",
      };
    if (health === "signed_out")
      return {
        tone: "off",
        title: "Uploads stopped when you signed out",
        line: "Turn them on again and your lead calls upload by themselves.",
        action: "turn_on",
      };
    return {
      tone: "off",
      title: "Automatic uploads are off",
      line: "Recordings stay on this phone until you turn uploads on.",
      action: "turn_on",
    };
  }
  const gap = gapHere(status, setup);
  if (gap) return { tone: "attention", ...GAPS[gap], action: gap };
  if (health === "terms")
    return {
      tone: "attention",
      title: "Agree to the new upload terms",
      line: `${waiting(status.healthCalls)} Sales XRay's upload terms changed; agree and they upload by themselves.`,
      action: "agree",
    };
  if (health === "signed_out")
    return {
      tone: "attention",
      title: "This phone was signed out",
      line: `${waiting(status.healthCalls)} Turn uploads on and they go by themselves.`,
      action: "turn_on",
    };
  if (health !== "ok")
    return {
      tone: "attention",
      title: "Calls are waiting on this phone",
      line: `${waiting(status.healthCalls)} ${holdWords(health)}.`,
      // A hold the seller can end says how: the rest go by themselves.
      action:
        health === "network"
          ? "battery"
          : health === "profile"
            ? "profile"
            : null,
    };
  const last = status.lastUploadAt;
  return {
    tone: "ok",
    title: "Uploading by itself",
    line: last
      ? `Last call uploaded ${agoText(last, now)}${status.lastUploadLead ? ` · ${status.lastUploadLead}` : ""}`
      : "Your next lead call uploads after its 60-second Undo.",
    action: null,
  };
}

/** "5 calls in 7 days have no recording, 3 of them incoming"; null when none, or an app that doesn't count them. */
export function unrecordedLine(
  status: AutoCaptureStatus | null,
): string | null {
  const count = status?.unrecorded;
  if (!count || count.calls <= 0) return null;
  const all = `${count.calls} lead ${count.calls === 1 ? "call" : "calls"} in ${count.days} days ${count.calls === 1 ? "has" : "have"} no recording`;
  if (count.incoming <= 0) return all;
  if (count.incoming >= count.calls)
    return `${all}, ${count.calls === 1 ? "incoming" : "all incoming"}`;
  return `${all}, ${count.incoming} of them incoming`;
}

function waiting(calls: number | undefined): string {
  if (!calls) return "Your next lead calls wait on this phone.";
  return calls === 1
    ? "1 lead call waits on this phone."
    : `${calls} lead calls wait on this phone.`;
}

/** The recordings folder row: what this phone reads. */
export function folderLine(
  status: AutoCaptureStatus | null,
  setup: SetupStatus | null,
): string {
  const picked = status?.folders?.[0];
  if (picked) return picked.split("/").filter(Boolean).join(" / ");
  const found = setup?.recorder?.folders?.find(
    (folder) => folder.recordings > 0,
  );
  if (found)
    return `${found.path.split("/").filter(Boolean).join(" / ")} (found by itself)`;
  return "Not chosen";
}

/** "6 min call · 3:40 pm", and the day before the time when it wasn't today, in India time. */
export function callLine(item: AutoCaptureItem, now: number): string {
  const parts: string[] = [];
  if (item.seconds && item.seconds > 0)
    parts.push(
      item.seconds < 60
        ? `${item.seconds} sec call`
        : `${Math.round(item.seconds / 60)} min call`,
    );
  if (item.stamp)
    parts.push(
      new Date(item.stamp).toLocaleString("en-IN", {
        ...(item.stamp < startOfIndiaDay(now)
          ? { day: "numeric", month: "short" }
          : {}),
        hour: "numeric",
        minute: "2-digit",
        timeZone: "Asia/Kolkata",
      }),
    );
  return parts.join(" · ");
}
