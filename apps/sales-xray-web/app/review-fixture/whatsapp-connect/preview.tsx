"use client";

/**
 * Settings → WhatsApp → Connect WhatsApp, every state of it with a made-up
 * number; its reads are answered here and nothing leaves the browser.
 * `?state=start` (default), `closed`, `refused`, `ours`, `working` (goes on by
 * itself), `pin`, `pay`, `ready`, `hello` (the answer has landed), `wait`.
 */
import { Suspense, useEffect, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { WhatsAppConnect } from "../../settings/whatsapp-connect";
import type {
  SetupNumber,
  SetupStep,
  Way,
} from "../../settings/whatsapp-connect-client";
import { RowsOnDesk } from "../../settings/phone-rows";
import { PageHeader } from "../../ui/kit";
import { WorkspaceAccessContext } from "../../workspace-access";

const OWNER = "00000000-0000-4000-8000-000000000001";
const TENANT = "00000000-0000-4000-8000-000000000004";
const SESSION = "00000000-0000-4000-8000-000000000005";
const NUMBER = "00000000-0000-4000-8000-000000000010";

/* As lead_desk/whatsapp/refusals.py says them. */
const PIN: Way = {
  key: "pin",
  title: "The number has a PIN",
  why: "This number has a 6-digit PIN from before, and WhatsApp asks for it.",
  fix: "Type the PIN. Forgot it? In WhatsApp Manager open the number, Settings, Two-step verification, and change it there first.",
  do: "pin",
  action: "Go on",
  url: "https://business.facebook.com/wa/manage/phone-numbers/",
};
const PAY: Way = {
  key: "payment",
  title: "WhatsApp needs a payment method",
  why: "WhatsApp needs a card or other payment method before you can write first.",
  fix: "Add it in WhatsApp Manager under Payment settings. Until then you can answer people who write to you, up to 1,000 answers a month.",
  do: "open",
  action: "Add a payment method",
  url: "https://business.facebook.com/wa/manage/home/",
};
const TRIES: Way = {
  key: "tries",
  title: "Too many tries",
  why: "WhatsApp allows a number to be set up 10 times in 3 days, and that is used up.",
  fix: "It goes on by itself after 3 days. Until then, use another number.",
  do: "wait",
  action: "Try again",
};
const REFUSALS: Way[] = [
  {
    key: "ordinary",
    title: "The number is already on WhatsApp",
    why: "This number is on ordinary WhatsApp, which can't be connected.",
    fix: "Move it to the WhatsApp Business app on the same phone (chats come along), then connect again. Or use a number that isn't on WhatsApp.",
    do: "connect",
    action: "Connect again",
  },
  {
    key: "two_step",
    title: "Two-step verification is on",
    why: "This number has two-step verification on.",
    fix: "Turn it off for the number in WhatsApp Manager, then connect again.",
    do: "open",
    action: "Open WhatsApp Manager",
    url: "https://business.facebook.com/wa/manage/phone-numbers/",
  },
  {
    key: "ours",
    title: "Sales XRay can't connect it now",
    why: "Meta isn't letting Sales XRay connect this number now. You did nothing wrong.",
    fix: "Write to us and we'll sort it out with Meta.",
    do: "ask",
    action: "Ask us",
  },
];

type Key = SetupStep["key"];
const KEYS: Key[] = ["number", "messages", "templates", "payment"];
const TITLES: Record<Key, string> = {
  number: "Number ready",
  messages: "Messages come to Chats",
  templates: "Ready messages",
  payment: "Payment",
};
const DONE: Record<Key, string> = {
  number: "It can send and receive.",
  messages: "You answer them. Nothing goes out by itself.",
  templates: "WhatsApp checks them, up to a day.",
  payment: "WhatsApp asks for nothing now.",
};
const NOW: Record<Key, string> = {
  number: "Setting up the number with WhatsApp",
  messages: "Switching on messages",
  templates: "Looking for your messages",
  payment: "Asking WhatsApp",
};

/** A number with its first `done` steps behind it. */
function number(
  done: number,
  stuck: Partial<Record<Key, Way>> = {},
  hello: "none" | "delivered" = "none",
): SetupNumber {
  const steps = KEYS.map((key, index): SetupStep => {
    const way = stuck[key];
    const state = way
      ? "stuck"
      : index < done
        ? "done"
        : index === done
          ? "now"
          : "wait";
    return {
      key,
      title: TITLES[key],
      state,
      words: way
        ? way.why
        : state === "done"
          ? DONE[key]
          : state === "now"
            ? NOW[key]
            : "",
      way,
      until:
        way?.do === "wait"
          ? new Date(Date.now() + 50 * 3_600_000).toISOString()
          : null,
    };
  });
  const ready = steps[0].state === "done" && steps[1].state === "done";
  return {
    id: NUMBER,
    displayNumber: "+91 90000 00000",
    verifiedName: "Fictional Coaching",
    onApp: false,
    ready,
    nextIn: steps.some((step) => step.state === "now") ? 1.2 : null,
    steps,
    hello: ready
      ? {
          link: "https://wa.me/919000000000?text=Hi%2C%20test%204821",
          state: hello,
          words:
            hello === "delivered"
              ? "It works both ways: your message came in and the answer is on your phone."
              : "",
        }
      : null,
  };
}

const STATES: Record<string, SetupNumber[]> = {
  working: [number(0)],
  pin: [number(4, { number: PIN })],
  wait: [number(4, { number: TRIES })],
  pay: [number(4, { payment: PAY })],
  ready: [number(4)],
  hello: [number(4, {}, "delivered")],
};

function answer(state: string) {
  let numbers = STATES[state] ?? [];
  let done = 0;
  return (path: string, method: string): unknown => {
    if (path === "/v1/lead-desk/whatsapp/setup")
      return { open: state !== "closed", numbers, refusals: REFUSALS };
    if (method === "POST" && path.endsWith("/setup")) {
      done = state === "working" ? done + 1 : 4;
      numbers = [number(done)];
      return numbers[0];
    }
    return {};
  };
}

function Preview() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const state =
      new URLSearchParams(window.location.search).get("state") ?? "start";
    const real = window.fetch;
    const says = answer(state);
    window.fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        window.location.origin,
      );
      return url.pathname.startsWith("/v1/")
        ? Response.json(says(url.pathname, init?.method ?? "GET"))
        : real(input, init);
    };
    if (state === "refused" || state === "ours")
      window.history.replaceState(
        window.history.state,
        "",
        `?state=${state}&connect_error=failed&why=${state === "ours" ? "ours" : "ordinary"}`,
      );
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only once its answers stand
    setReady(true);
    return () => {
      window.fetch = real;
    };
  }, []);
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: OWNER, sessionId: SESSION, tenantId: TENANT },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Coaching",
            role: "owner",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      <AcquisitionShell authenticated active="account" pageName="Settings">
        <div style={{ display: "grid", gap: 16 }}>
          <PageHeader title="Connect WhatsApp" />
          <RowsOnDesk>{ready ? <WhatsAppConnect /> : null}</RowsOnDesk>
        </div>
      </AcquisitionShell>
    </WorkspaceAccessContext.Provider>
  );
}

export function WhatsAppConnectPreview() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
