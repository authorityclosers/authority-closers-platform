import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AutoCaptureStatus, SetupStatus } from "../leads/native-phone";
import type { AutoAnalysis } from "./auto-analysis-client";

// What Privacy does to this phone's uploads: only the seller's own Off ends them.
const phone = vi.hoisted(() => ({
  status: null as AutoCaptureStatus | null,
  checklist: null as Partial<SetupStatus> | null,
  setups: [] as Array<[boolean, boolean]>,
  retries: 0,
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  autoCaptureStatus: async () => phone.status,
  autoCaptureSetup: async (on: boolean, wifiOnly: boolean) => {
    phone.setups.push([on, wifiOnly]);
    phone.status = {
      ...(phone.status as AutoCaptureStatus),
      on,
      wifiOnly,
      health: on ? "ok" : "off",
    };
    return phone.status;
  },
  autoCaptureRetry: async () => {
    phone.retries += 1;
    phone.status = { ...(phone.status as AutoCaptureStatus), health: "ok" };
    return phone.status;
  },
  setupStatus: async () => phone.checklist,
  onPhoneSignal: () => () => undefined,
}));

import { AutoAnalysisPanel } from "./auto-analysis-panel";
import { AutoCapturePanel } from "./auto-capture-panel";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const TERMS_NOW = "d".repeat(64);
const view = (extra: Partial<AutoAnalysis>): AutoAnalysis => ({
  schema: "sales-xray-auto-analysis/1",
  state: "on",
  can_start: true,
  since: "2026-11-02T05:30:00+00:00",
  terms_sha256: TERMS_NOW,
  ai_level: "full",
  notice: {
    version: "auto-analysis-2026-10-26",
    language: "en",
    title: "Analyse my calls automatically",
    text: "Fictional words to agree to.",
    policy_sha256: "c".repeat(64),
  },
  ...extra,
});
/** The upload terms changed since this seller agreed. */
const ASKED_AGAIN = {
  state: "ask",
  can_start: false,
  terms_sha256: "b".repeat(64),
} as const;

let root: Root;
let host: HTMLDivElement;
let answer: AutoAnalysis;

beforeEach(() => {
  phone.status = { supported: true, on: true, wifiOnly: true, health: "ok" };
  phone.checklist = null;
  phone.setups = [];
  phone.retries = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/upload-policy"))
        return Response.json({
          schema: "ac.sales-xray.private-upload-consent/1",
          max_cost_paise: 0,
          policy_sha256: TERMS_NOW,
          title: "Upload your call and get your report",
          description: "Fictional upload terms.",
          privacy_details: "Fictional privacy details.",
          maximum_file_bytes: 100_000_000,
          maximum_call_seconds: 3600,
          retention_days: 30,
        });
      if (init?.method === "POST") {
        const { decision } = JSON.parse(String(init.body)) as {
          decision: string;
        };
        answer =
          decision === "granted"
            ? view({})
            : view({ state: "off", can_start: false });
      }
      return Response.json(answer);
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** A computer's width, or a phone's. */
const width = (desk: boolean) =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: desk,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 0));
  });
const open = async (next: AutoAnalysis) => {
  answer = next;
  await act(async () => root.render(<AutoAnalysisPanel />));
  await settle();
};
/** The whole card about uploads, with its own way to turn them on. */
const openCard = async (next: AutoAnalysis) => {
  await act(async () =>
    root.render(
      <AutoCapturePanel consentOn={next.can_start} choice={next.state} />,
    ),
  );
  await settle();
};
const press = async (button: HTMLElement) => {
  await act(async () => button.click());
  await settle();
};
const row = () => host.querySelector("#automatic-call-uploads")?.textContent;

describe.each([
  ["on a phone", false],
  ["on a wide screen", true],
])("this phone's uploads %s", (_where, desk) => {
  beforeEach(() => width(desk));

  it("stay on while new terms wait for a yes", async () => {
    phone.status = { ...phone.status!, health: "terms", healthCalls: 2 };
    await open(view(ASKED_AGAIN));
    expect(phone.setups).toEqual([]);
    expect(phone.status?.on).toBe(true);
    if (!desk) expect(row()).toBe("Call uploadsLook");
  });

  it("stay on while AI on calls is off for the seller: the phone holds or stops them itself", async () => {
    await open(view({ can_start: false, ai_level: "off" }));
    expect(phone.setups).toEqual([]);
  });

  it("end when the seller turned automatic analysis off", async () => {
    await open(view({ state: "off", can_start: false }));
    expect(phone.setups).toEqual([[false, true]]);
    if (!desk) expect(row()).toBe("Call uploadsOff");
  });
});

it("the card says calls wait while something is missing, and that they upload once nothing is", async () => {
  phone.status = { ...phone.status!, callLogMatch: false };
  await openCard(view({}));
  expect(host.textContent).toContain("Allow call history");
  expect(host.textContent).toContain(
    "On, but lead calls wait on this phone. The check above says why.",
  );
  expect(host.textContent).not.toContain("upload in the background");
  await act(async () => root.unmount());
  root = createRoot(host);
  phone.status = { ...phone.status!, callLogMatch: true };
  await openCard(view({}));
  expect(host.textContent).toContain(
    "On: matched lead calls upload in the background",
  );
  expect(host.textContent).not.toContain("Allow call history");
});

it("on a phone whose Phone app keeps its recordings to itself, the row says By hand", async () => {
  width(false);
  phone.checklist = {
    checks: {},
    recorder: {
      kind: "private",
      maker: "google",
      dialerLabel: "Phone by Example",
      recording: "private",
      folders: [],
      switchTo: null,
    },
  };
  await open(view({}));
  expect(row()).toBe("Call uploadsBy hand");
  expect(phone.setups).toEqual([]);
});

it.each([
  ["private", "private", "This phone can't send calls by itself."],
  ["folder", "off", "On, but lead calls wait on this phone."],
] as const)(
  "the card promises no uploads while the Phone app's recordings are %s, %s",
  async (kind, recording, says) => {
    phone.checklist = {
      checks: {},
      recorder: {
        kind,
        maker: "other",
        dialerLabel: "Phone by Example",
        recording,
        folders: [],
        switchTo: null,
      },
    };
    await openCard(view({}));
    expect(host.textContent).toContain(says);
    expect(host.textContent).not.toContain("upload in the background");
  },
);

it("agreeing to the new terms leaves uploads on and sends the waiting calls at once", async () => {
  width(false);
  phone.status = { ...phone.status!, health: "terms", healthCalls: 2 };
  await open(view(ASKED_AGAIN));
  await press(host.querySelector<HTMLButtonElement>('button[role="switch"]')!);
  const agree = [
    ...document.querySelectorAll<HTMLButtonElement>("dialog button"),
  ].find((button) => button.textContent === "Turn on")!;
  await press(agree);
  expect(phone.setups).toEqual([]);
  expect(phone.retries).toBe(1);
  expect(phone.status?.on).toBe(true);
});

it("after a sign-out, the button the check names is there and turns uploads on", async () => {
  phone.status = { ...phone.status!, health: "signed_out", healthCalls: 2 };
  await openCard(view({}));
  expect(host.textContent).toContain("Turn uploads on below");
  const button = host.querySelector<HTMLElement>(
    '[data-sx-feature="settings_auto_capture_save"]',
  )!;
  expect(button.textContent).toBe("Turn uploads on");
  await press(button);
  expect(phone.setups).toEqual([[true, true]]);
  expect(button.textContent).toBe("Turn uploads off");
});
