/**
 * Alerts in the iPhone app, through Apple's push service. The app opens a
 * channel of its own to Sales XRay's pages (webkit.messageHandlers.SXAlerts;
 * sales-xray-apps, PhoneAlerts.swift): the Android channel (SXPhone) stays
 * Android's, so nothing else of the Android app turns on here.
 *
 * Older iPhone apps have no channel and a browser has none: every answer is
 * null and nothing shows. The same while the server's switch is off
 * (`iphone` in /v1/lead-desk/push).
 */

export type IPhoneAlerts = {
  /** The phone allows Sales XRay's notifications. */
  allowed: boolean;
  /** Apple's question was answered before: it is asked only once. */
  asked: boolean;
  /** This phone's alert address, once allowed. */
  token: string | null;
  /** The app's own version. */
  version: string | null;
};

type Channel = { postMessage: (message: unknown) => Promise<unknown> };

function channel(): Channel | null {
  try {
    const found = (
      window as unknown as {
        webkit?: { messageHandlers?: { SXAlerts?: Partial<Channel> } };
      }
    ).webkit?.messageHandlers?.SXAlerts;
    return typeof found?.postMessage === "function" ? (found as Channel) : null;
  } catch {
    return null;
  }
}

/** True in an iPhone app that can get alerts. */
export function hasIPhoneAlerts(): boolean {
  return typeof window !== "undefined" && channel() !== null;
}

async function ask(
  method: string,
  more: Record<string, unknown> = {},
): Promise<Record<string, unknown> | null> {
  try {
    // Called on the handler itself: WebKit refuses it on anything else.
    const answer = await channel()?.postMessage({ method, ...more });
    return answer && typeof answer === "object"
      ? (answer as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function read(raw: Record<string, unknown> | null): IPhoneAlerts | null {
  if (raw?.supported !== true) return null;
  const word = (value: unknown) =>
    typeof value === "string" && value ? value : null;
  return {
    allowed: raw.allowed === true,
    asked: raw.asked === true,
    token: word(raw.token),
    version: word(raw.version),
  };
}

/** What the phone says now. Never asks the person. */
export const iPhoneAlerts = async () => read(await ask("status"));

/** Apple's own question, once; the page has said before what alerts are for. */
export const allowIPhoneAlerts = async () => read(await ask("enable"));

/** Sales XRay's page in the phone's Settings, after a no. */
export const openIPhoneSettings = () => void ask("openSettings");

/** The number on the app's icon; 0 takes it away. */
export const markIPhoneIcon = (count: number) => void ask("badge", { count });

/** The addresses the server has, by account and workspace (push-keeper.tsx). */
export const sentAddresses = new Map<string, string>();

/** Signing out waits this long for the server to forget the phone. */
const FORGET_WAIT_MS = 3_000;

/**
 * Before the sign-out itself, while this person may still say so: the server
 * forgets the iPhone. The words of an alert come with the push, so an address
 * kept there would go on showing this person's alerts to whoever has the
 * phone. Never holds a sign-out back.
 */
export async function forgetIPhoneAddress(): Promise<void> {
  if (!hasIPhoneAlerts()) return;
  // Still signed in after all: the address is sent again.
  sentAddresses.clear();
  const ending = new AbortController();
  const forget = async () => {
    const phone = await iPhoneAlerts();
    if (!phone?.token || ending.signal.aborted) return;
    await fetch("/v1/lead-desk/devices/forget", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: ending.signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: phone.token, platform: "ios" }),
    });
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    forget().catch(() => undefined),
    new Promise<void>((done) => {
      timer = setTimeout(done, FORGET_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  ending.abort();
}

/** Signed out: this phone gets no more alerts, and its icon says nothing. */
export const stopIPhoneAlerts = async () => {
  await ask("reset");
};
