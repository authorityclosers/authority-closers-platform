import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PHONE_SETUP_PANEL_ATTRIBUTE } from "../capture-setup/capture-setup-rules";
import { buzz } from "../leads/native-phone";
import { resetBackCloseForTests } from "../ui/back-close";
import { PhoneSetupPanel, VibrationPanel } from "./phone-panel";
import { RowsOnDesk } from "./phone-rows";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Settings → Phone & alerts (owner, 24 Oct 2026: "simpler least steps
// workflows"): each line one tap from its fix; vibration in one tap.

type Listener = (event: { data: unknown }) => void;
type Sent = { method: string; args: Record<string, unknown> };

function fakePhone(answer: (message: Sent) => unknown) {
  const listeners: Listener[] = [];
  const sent: Sent[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: (_: string, listener: Listener) =>
      listeners.push(listener),
    postMessage: (data: string) => {
      const message = JSON.parse(data) as Sent & { id: string };
      sent.push({ method: message.method, args: message.args });
      const result = answer(message);
      queueMicrotask(() =>
        listeners.forEach((listener) =>
          listener({
            data: JSON.stringify({ id: message.id, ok: true, result }),
          }),
        ),
      );
    },
  });
  return sent;
}

const CHECKS = {
  calls: true,
  recordings: true,
  notifications: true,
  recorder: false,
  folder: false,
  battery: false,
  autostart: true,
  testCall: false,
  callLog: true,
};

const setup = {
  checks: CHECKS,
  family: "xiaomi",
  model: "Redmi Note 8 Pro",
  autostartNeeded: true,
  version: "0.3.100",
  device: "5c0de5a7-0000-4000-8000-00000000d5c5",
};

let root: Root;
let host: HTMLDivElement;

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => await Promise.resolve());
}

const buttons = (label: string) =>
  [...host.querySelectorAll("button")].filter(
    (item) =>
      item.textContent?.trim() === label ||
      (label === "Fix" && item.textContent?.endsWith("Fix")),
  );

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response("{}")),
  );
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute("open");
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  resetBackCloseForTests();
});

it("shows what the phone still needs, each line one tap from its fix", async () => {
  fakePhone(({ method }) =>
    method === "callRecorderStatus"
      ? { available: false, enabled: false }
      : setup,
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.textContent).toContain("5 of 9 done");
  // The way through, the four that are left, and what is done as one row.
  expect(host.querySelectorAll("li")).toHaveLength(6);
  expect(host.textContent).toContain(
    "DoneCalls and call history, Call recordings, Notifications",
  );
  // The recorder and battery have a Fix; the folder and the test call tick
  // by themselves.
  expect(buttons("Fix")).toHaveLength(2);

  // A Fix opens the one setup panel at that screen (owner, 12 Dec 2026).
  const asked = opened();
  await act(async () => buttons("Fix")[1].click());
  expect(asked).toEqual([{ step: "battery" }]);
});

it("holds Finish setting up while it offers Set up this phone, and only then (tester report 217)", async () => {
  const marked = () =>
    document.documentElement.hasAttribute(PHONE_SETUP_PANEL_ATTRIBUTE);
  let checks = CHECKS;
  fakePhone(({ method }) =>
    method === "callRecorderStatus"
      ? { available: true, enabled: true }
      : { ...setup, checks },
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(buttons("Set up this phone")).toHaveLength(1);
  expect(marked()).toBe(true);
  // Everything done: nothing offered, nothing held.
  checks = Object.fromEntries(
    Object.keys(CHECKS).map((key) => [key, true]),
  ) as typeof CHECKS;
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel key="again" />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(buttons("Set up this phone")).toHaveLength(0);
  expect(marked()).toBe(false);
  // Leaving the page lets it go.
  checks = CHECKS;
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel key="third" />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(marked()).toBe(true);
  await act(async () => root.render(<></>));
  expect(marked()).toBe(false);
});

it("lists a picked recordings folder as done, as the count does", async () => {
  // Redmi QA on production (14 Nov 2026): "5 of 9 done" over a list that still
  // had Call recordings with its Fix and Recordings folder found, on a phone
  // whose folder was picked; the test call still waits for a recording.
  fakePhone(({ method }) =>
    method === "callRecorderStatus"
      ? { available: false, enabled: false }
      : {
          ...setup,
          checks: { ...CHECKS, recordings: false },
          store: "play",
          folderPickSupported: true,
          folderPicked: true,
        },
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.textContent).toContain("6 of 9 done");
  const lines = [...host.querySelectorAll("li")].map(
    (line) => line.textContent,
  );
  expect(lines).toHaveLength(5);
  for (const [at, name] of [
    "Call recorder on",
    "Battery unrestricted",
    "Test call recorded",
  ].entries())
    expect(lines[at + 1]).toContain(name);
  expect(host.textContent).toContain(
    "Call recordings, Notifications, Recordings folder found",
  );
});

it("opens the one setup panel for everything still to do from one button", async () => {
  fakePhone(({ method }) =>
    method === "callRecorderStatus"
      ? { available: false, enabled: false }
      : {
          ...setup,
          checks: { ...CHECKS, notifications: false },
        },
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <PhoneSetupPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  const asked = opened();
  await act(async () => buttons("Set up this phone")[0].click());
  expect(asked).toEqual([{ step: undefined }]);
});

/** What the one setup panel was asked to open (its step, or none for all). */
function opened(): unknown[] {
  const asked: unknown[] = [];
  window.addEventListener("sx-permissions-open", (event) =>
    asked.push((event as CustomEvent<unknown>).detail),
  );
  return asked;
}

it("shows no phone setup, and no vibration, on a computer", async () => {
  await act(async () =>
    root.render(
      <>
        <PhoneSetupPanel />
        <VibrationPanel />
      </>,
    ),
  );
  await settle();
  expect(host.innerHTML).toBe("");
});

it("turns vibration off in one tap, and then nothing buzzes", async () => {
  const vibrate = vi.fn(() => true);
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  // A phone's browser: a touch screen that vibrates.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("coarse"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  await act(async () => root.render(<VibrationPanel />));
  const toggle = host.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Vibration"]',
  )!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  buzz("tick");
  expect(vibrate).toHaveBeenCalledTimes(1);

  await act(async () => toggle.click());
  await settle();
  // No "are you sure" for a switch like this one.
  expect(host.querySelector("dialog[open]")).toBeNull();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  buzz("tick");
  expect(vibrate).toHaveBeenCalledTimes(1);
});
