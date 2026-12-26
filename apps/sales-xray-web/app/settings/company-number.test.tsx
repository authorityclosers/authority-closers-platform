import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { spacedNumber, type CompanyNumber } from "../leads/company-call-client";
import { CompanyCallingPanel } from "./company-calling";
import { CompanyNumberScreen } from "./company-number";
import { subScreenAt } from "./settings-subscreens";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW: CompanyNumber = {
  available: true,
  canManage: true,
  step: "choose",
  stage: 0,
  kind: null,
  business: "Made Up Traders",
  paper: null,
  papers: [
    { type: "gst", label: "GST certificate", name: null },
    { type: "udyam", label: "Udyam certificate", name: null },
    {
      type: "incorporation",
      label: "Certificate of Incorporation",
      name: null,
    },
  ],
  number: null,
  reason: null,
  myMobile: "+919800000001",
  legalWait: false,
};
const CALLING = { available: false, on: false, blockers: [], sources: [] };

let root: Root;
let host: HTMLDivElement;
let state: CompanyNumber;
let sent: Array<{ url: string; method: string; body: Record<string, unknown> }>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  state = VIEW;
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/calling")) return Response.json(CALLING);
      if (init?.method) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sent.push({ url: String(url), method: init.method, body });
        if (String(url).endsWith("/paper"))
          state = {
            ...state,
            step: "ready",
            paper: { ...VIEW.papers[0], name: String(body.name) },
          };
        else if (String(url).endsWith("/start"))
          state = { ...state, step: "working", stage: 1 };
        else
          state = {
            ...state,
            step: "paper",
            kind: body.kind as CompanyNumber["kind"],
          };
      }
      return Response.json(state);
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1)
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
};
const show = async () => {
  await act(async () => root.render(<CompanyNumberScreen />));
  await settle();
};
const tap = async (name: string) => {
  const button = [...host.querySelectorAll("button")].find((node) =>
    node.textContent?.includes(name),
  );
  expect(button, name).toBeTruthy();
  await act(async () => button!.click());
  await settle();
};
const pick = async (file: File) => {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await settle();
};

it("gives a company its number in three taps and one paper", async () => {
  await show();
  expect(host.querySelector("h2")?.textContent).toBe(
    "A number for your company",
  );
  await tap("Give me a number");
  expect(host.querySelector("h2")?.textContent).toBe("Add one paper");
  await pick(new File(["%PDF-1.7"], "gst.pdf", { type: "application/pdf" }));
  expect(host.querySelector("h2")?.textContent).toBe("Ready to start");
  await tap("Start my number");
  expect(host.querySelector("h2")?.textContent).toBe(
    "Your number is on its way",
  );
  expect(host.textContent).toContain("calls go from your phone");
  expect(sent).toEqual([
    {
      url: "/v1/lead-desk/calling/number",
      method: "PUT",
      body: { kind: "new" },
    },
    {
      url: "/v1/lead-desk/calling/number/paper",
      method: "PUT",
      body: {
        type: "gst",
        business: "Made Up Traders",
        name: "gst.pdf",
        data: btoa("%PDF-1.7"),
      },
    },
    {
      url: "/v1/lead-desk/calling/number/start",
      method: "POST",
      body: { mobile: "+919800000001" },
    },
  ]);
  // No price, no other company's name, no address outside the app.
  expect(host.textContent).not.toMatch(/₹|plivo|https?:/i);
  expect(host.querySelector('a[href^="http"]')).toBeNull();
});

it("says why someone with a number gets a new one", async () => {
  await show();
  await tap("I already have one");
  expect(host.textContent).toContain("can't show a SIM's number");
  expect(host.textContent).toContain("Your own keeps working.");
});

it("doesn't send a file that is too big", async () => {
  state = { ...VIEW, step: "paper", kind: "new" };
  await show();
  const big = new File(["%PDF"], "big.pdf", { type: "application/pdf" });
  Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
  await pick(big);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("5 MB");
  expect(sent).toEqual([]);
});

it("shows where it stands, and a refused paper as one thing to do", async () => {
  state = { ...VIEW, step: "working", stage: 2 };
  await show();
  expect(
    [...host.querySelectorAll("li")].map((item) => item.dataset.state),
  ).toEqual(["done", "now", "next"]);
  await act(async () => root.unmount());
  root = createRoot(host);
  state = {
    ...VIEW,
    step: "refused",
    reason: "This paper has expired. Download a new copy and add it.",
  };
  await show();
  expect(host.querySelector("h2")?.textContent).toBe("Add the paper again");
  expect(host.textContent).toContain("This paper has expired.");
});

it("says the number, and that calls wait for the legal check", async () => {
  state = { ...VIEW, step: "live", number: "+912200000001", legalWait: true };
  await show();
  expect(host.querySelector("h2")?.textContent).toBe("+91 22 0000 0001");
  expect(host.textContent).toContain("after the legal check");
  expect(spacedNumber("+15555550100")).toBe("+15555550100");
});

it("lets only the people who run the company set it up", async () => {
  state = { ...VIEW, canManage: false };
  await show();
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("Your owner or admin sets it up.");
});

it("shows in Selling only where the company's switch is on", async () => {
  const panel = async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<CompanyCallingPanel />));
    await settle();
  };
  await panel();
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/selling/number",
  );
  expect(subScreenAt("/settings/selling/number")?.title).toBe("Company number");
  state = { ...VIEW, canManage: false };
  await panel();
  expect(host.innerHTML).toBe("");
  state = { ...VIEW, available: false };
  await panel();
  expect(host.innerHTML).toBe("");
});
