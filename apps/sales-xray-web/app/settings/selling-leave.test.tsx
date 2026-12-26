import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readMe, setTaking } from "../leads/leads-client";
import {
  readMyAvailability,
  saveAvailability,
  type Availability,
} from "../leads/leave-client";
import { SellingSettings } from "./selling";
import { RowsOnDesk } from "./phone-rows";

vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  readMe: vi.fn(),
  setTaking: vi.fn(),
}));
vi.mock("../leads/leave-client", async (original) => ({
  ...(await original<typeof import("../leads/leave-client")>()),
  readMyAvailability: vi.fn(),
  saveAvailability: vi.fn(),
}));
vi.mock("../call-ai/call-ai-client", () => ({
  readCallAi: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("../leads/alerts-card", () => ({ AlertsCard: () => null }));
vi.mock("../leads/phone-log-card", () => ({ PhoneLogCard: () => null }));
vi.mock("./company-calling", () => ({ CompanyCallingPanel: () => null }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const leave: Availability = {
  person_id: "fictional-person",
  name: "Fictional seller",
  revision: 1,
  status: "on_leave",
  state: "on_leave",
  starts_on: "2026-12-04",
  ends_on: null,
  reason: null,
  assigned_leads: 0,
  today: "2026-12-04",
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  document.documentElement.lang = "en";
});
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (v) => v.textContent === name,
  )!;

const manage = () =>
  document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Manage leave for yourself"]',
  )!;

it.each([
  ["en", "On leave: new leads go to teammates until you return."],
  ["hi", "छुट्टी पर हैं: आपके लौटने तक नए लीड साथियों को मिलेंगे।"],
  ["mr", "रजेवर आहात: तुम्ही परत येईपर्यंत नवीन लीड सहकाऱ्यांकडे जातील."],
])(
  "keeps saved Taking ON through leave and Return in %s",
  async (lang, text) => {
    document.documentElement.lang = lang;
    vi.mocked(readMe).mockResolvedValue({
      person_id: leave.person_id,
      name: leave.name,
      role: "member",
      can_manage: false,
      taking_leads: true,
    });
    vi.mocked(readMyAvailability).mockResolvedValue(leave);
    const returned = {
      ...leave,
      revision: 2,
      status: "available" as const,
      state: "available" as const,
    };
    vi.mocked(saveAvailability).mockImplementation(async () => {
      vi.mocked(readMyAvailability).mockResolvedValue(returned);
      return returned;
    });
    await act(async () =>
      root.render(
        <RowsOnDesk>
          <SellingSettings />
        </RowsOnDesk>,
      ),
    );
    expect(host.textContent).toContain(text);
    expect(host.textContent).not.toContain("You're receiving new leads");
    expect(
      host.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(setTaking).not.toHaveBeenCalled();
    await act(async () => manage().click());
    await act(async () => button("I'm back (available)").click());
    expect(saveAvailability).toHaveBeenCalledWith(
      leave,
      { status: "available" },
      expect.any(String),
    );
    expect(host.textContent).not.toContain(text);
    expect(host.textContent).toContain("You're receiving new leads");
    expect(
      host.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(setTaking).not.toHaveBeenCalled();
  },
);

it("keeps Taking OFF after Return", async () => {
  vi.mocked(readMe).mockResolvedValue({
    person_id: leave.person_id,
    name: leave.name,
    role: "member",
    can_manage: false,
    taking_leads: false,
  });
  vi.mocked(readMyAvailability).mockResolvedValue(leave);
  vi.mocked(saveAvailability).mockResolvedValue({
    ...leave,
    revision: 2,
    status: "available",
    state: "available",
  });
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <SellingSettings />
      </RowsOnDesk>,
    ),
  );
  expect(host.textContent).toContain(
    "On leave: new leads go to teammates until you return.",
  );
  expect(
    host.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
  ).toBe("false");
  await act(async () => manage().click());
  await act(async () => button("I'm back (available)").click());
  expect(host.textContent).toContain("Paused: new leads go to others");
  expect(
    host.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
  ).toBe("false");
  expect(setTaking).not.toHaveBeenCalled();
});

it("keeps the normal status for future leave", async () => {
  vi.mocked(readMe).mockResolvedValue({
    person_id: leave.person_id,
    name: leave.name,
    role: "member",
    can_manage: false,
    taking_leads: true,
  });
  vi.mocked(readMyAvailability).mockResolvedValue({
    ...leave,
    state: "scheduled",
    starts_on: "2026-12-05",
  });
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <SellingSettings />
      </RowsOnDesk>,
    ),
  );
  expect(host.textContent).toContain("You're receiving new leads");
  expect(host.textContent).not.toContain(
    "On leave: new leads go to teammates until you return.",
  );
  expect(setTaking).not.toHaveBeenCalled();
});
