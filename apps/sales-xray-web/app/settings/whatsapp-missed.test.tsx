// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined }),
}));
vi.mock("../notice-center", () => ({ notify: () => undefined }));
vi.mock("../ui/desk", () => ({ useDesk: () => false }));
vi.mock("../ui/brand-tile", () => ({ BrandTile: () => null }));
vi.mock("../report-entities", () => ({ BrandMark: () => null }));

import { repliesHeld } from "../leads/whatsapp-reach";
import type { WaNumber } from "../leads/whatsapp-client";
import { AppScreen } from "./app-screens";
import { forgetApps } from "./apps-store";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NUMBER = "6b7c0f4e-0000-4000-8000-000000000001";
const PHONES = {
  key: "test_phones",
  short: "New leads get no first message. Only your test phones do.",
  reason: "The number sends only to the test phones saved here.",
  fix: "Choose Everyone when you are ready.",
  page: "/settings/apps/whatsapp/sending",
  action: "Choose who gets messages",
};
const PAYMENT = {
  key: "payment",
  short: "New leads get no first message. WhatsApp has no payment method.",
  reason: "Refused.",
  fix: "Add one.",
  page: "https://business.facebook.com/wa/manage/home/",
  action: "Add a payment method",
};
const lead = (over: Record<string, unknown>) => ({
  leadId: "lead-1",
  name: "Asha Example",
  at: "2026-12-24T08:00:00Z",
  reason: "Only test phones got messages",
  contacted: false,
  ready: true,
  needsYes: false,
  commandId: "6b7c0f4e-0000-4000-8000-0000000000aa",
  values: ["Asha"],
  ...over,
});

let host: HTMLElement;
let root: Root;
let blocks: unknown[];
let leads: unknown[];
let refuse: boolean;
let sent: { path: string; body: Record<string, unknown> }[];

const status = () => ({
  configured: true,
  numbers: [
    {
      id: NUMBER,
      displayNumber: "+91 90000 00000",
      autoReplies: {
        firstReply: {
          on: true,
          template: "lead_welcome",
          language: "en",
          who: "every_lead",
          agreed: true,
        },
        outOfHours: { on: false, text: "" },
      },
      dispatchPolicy: {
        mode: "ALLOWLIST_ONLY",
        allowlist: ["+919000000001"],
        paused: false,
        revision: 3,
        enforced: true,
        globalStop: false,
      },
      blocks,
      missed: {
        days: 7,
        count: leads.length,
        reasons: [
          {
            key: "test_phones",
            words: "Only test phones got messages",
            count: leads.length,
          },
        ],
      },
      testPhone: "+919000000001",
    },
  ],
  templates: [
    {
      name: "lead_welcome",
      language: "en",
      category: "UTILITY",
      status: "APPROVED",
      text: "Hi {{1}}, thank you.",
      parts: 1,
    },
  ],
});

beforeEach(() => {
  forgetApps();
  blocks = [];
  leads = [lead({})];
  refuse = false;
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("/v1/lead-desk", "");
      if (init.method === "POST")
        sent.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith("/missed"))
        return Response.json({ ...status().numbers[0].missed, leads });
      if (path.startsWith("/leads/"))
        return Response.json(
          {
            messages: refuse
              ? [{ direction: "out", error: "This number is paused." }]
              : [],
          },
          { headers: refuse ? { "x-whatsapp-error": "1" } : {} },
        );
      if (path === "/integrations/whatsapp/test")
        return Response.json({
          testId: "wa-1",
          status: "failed",
          words: "This number sends only to its test phones.",
          steps: [],
        });
      return Response.json(status());
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (part: string) => {
  await act(async () =>
    root.render(<AppScreen key={part} slug={`whatsapp/${part}`} />),
  );
  await act(async () => undefined);
};
const cure = () =>
  host.querySelector('[data-sx-feature="settings_whatsapp_cure"]');
const tap = (selector: string) =>
  act(async () => {
    host.querySelector<HTMLElement>(selector)!.click();
  });

it("says that a first message that is on reaches nobody, with one way to cure it", async () => {
  blocks = [PHONES, PAYMENT];
  await show("replies");
  expect(host.textContent).toContain(PHONES.short);
  // One line at a time: the first to cure.
  expect(host.textContent).not.toContain(PAYMENT.short);
  expect(cure()?.getAttribute("href")).toBe("/settings/apps/whatsapp/sending");
  expect(cure()?.textContent).toBe("Choose who gets messages");
});

it("says what to do instead of a button on the screen that cures it", async () => {
  blocks = [PHONES];
  await show("sending");
  expect(host.textContent).toContain(PHONES.short);
  expect(host.textContent).toContain(PHONES.fix);
  expect(cure()).toBeNull();
});

it("opens Meta's page beside the app for a missing payment method", async () => {
  blocks = [PAYMENT];
  await show("sending");
  expect(cure()?.getAttribute("href")).toBe(PAYMENT.page);
  expect(cure()?.getAttribute("target")).toBe("_blank");
});

it("shows no line and no count when all is well", async () => {
  leads = [];
  await show("replies");
  expect(cure()).toBeNull();
  expect(host.textContent).not.toContain("no first message");
});

it("counts who missed it where the first message is set up", async () => {
  await show("replies");
  expect(host.textContent).toContain("1 new lead got no first message");
  expect(host.textContent).toContain(
    "Last 7 days · Only test phones got messages",
  );
  expect(
    host.querySelector('a[href="/settings/apps/whatsapp/missed"]'),
  ).not.toBeNull();
});

it("sends a missed lead theirs only on a tap, through the lead's own send", async () => {
  leads = [
    lead({}),
    lead({
      leadId: "lead-2",
      name: "Ravi Example",
      ready: false,
      needsYes: true,
    }),
  ];
  await show("missed");
  expect(sent).toEqual([]);
  // No yes on record: the lead opens, nothing to send.
  expect(host.textContent).toContain("no yes to WhatsApp yet");
  expect(host.querySelector('a[href="/leads?lead=lead-2"]')).not.toBeNull();
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    path: "/leads/lead-1/whatsapp",
    body: { numberId: NUMBER, template: "lead_welcome", values: ["Asha"] },
  });
  expect(host.textContent).toContain("Sent");
});

it("keeps Send when WhatsApp refuses, and says why", async () => {
  refuse = true;
  await show("missed");
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(host.textContent).toContain("This number is paused.");
  expect(
    host.querySelector('[data-sx-feature="settings_whatsapp_missed_send"]'),
  ).not.toBeNull();
});

it("never sends a second one when the answer was lost", async () => {
  const answer = globalThis.fetch;
  let lost = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const result = await answer(input, init);
      if (init.method === "POST" && lost) {
        lost = false;
        throw new TypeError("offline");
      }
      return result;
    }),
  );
  await show("missed");
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(host.textContent).toContain("Check your connection");
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(sent).toHaveLength(2);
  expect(sent[0].body.commandId).toBe(sent[1].body.commandId);
});

it("offers no Send while the number can't reach leads", async () => {
  blocks = [PHONES];
  await show("missed");
  expect(
    host.querySelector('[data-sx-feature="settings_whatsapp_missed_send"]'),
  ).toBeNull();
  expect(cure()).not.toBeNull();
});

it("tests the first message on your own phone", async () => {
  await show("replies");
  expect(host.textContent).toContain("Send me a test");
  await tap('[data-sx-feature="settings_whatsapp_first_test"]');
  expect(sent[0]).toMatchObject({
    path: "/integrations/whatsapp/test",
    body: { numberId: NUMBER, firstMessage: true },
  });
  expect(host.textContent).toContain("only to its test phones");
});

it("asks for a yes only where a yes is what is missing", async () => {
  leads = [lead({ reason: "No phone number", ready: false })];
  await show("missed");
  expect(host.textContent).toContain("No phone number");
  expect(host.textContent).not.toContain("no yes to WhatsApp yet");
});

it("sends under the list's own id, so two people's taps are one message", async () => {
  await show("missed");
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(sent[0].body.commandId).toBe("6b7c0f4e-0000-4000-8000-0000000000aa");
});

it("takes a new id for another try after WhatsApp refused", async () => {
  refuse = true;
  await show("missed");
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  await tap('[data-sx-feature="settings_whatsapp_missed_send"]');
  expect(sent).toHaveLength(2);
  expect(sent[1].body.commandId).not.toBe(sent[0].body.commandId);
});

it("says which automatic reply still goes out when only one is held back", () => {
  const rules = {
    firstReply: { on: true },
    outOfHours: { on: true },
  } as WaNumber["autoReplies"];
  const held = (...keys: string[]) =>
    repliesHeld({
      autoReplies: rules,
      blocks: keys.map((key) => ({ ...PHONES, key })),
    });
  expect(held()).toBeNull();
  expect(held("test_phones", "hours")).toBe("On, but not going out");
  expect(held("template", "hours")).toBe("On, but not going out");
  expect(held("hours")).toBe("Only the first reply goes out");
  expect(held("template")).toBe("Only after-hours replies go out");
  expect(
    repliesHeld({
      autoReplies: { ...rules, outOfHours: { on: false } },
      blocks: [{ ...PHONES, key: "blanks" }],
    }),
  ).toBe("On, but not going out");
});
