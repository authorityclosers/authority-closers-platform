// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("./leakage-settings-client", () => ({
  LEAKAGE_CHANGED: "sx-leakage-changed",
  readLeakageSettings: settings.read,
  saveLeakageSettings: settings.save,
}));
const said = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../notice-center", () => said);
const address = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address.query),
  usePathname: () => "/reports/leakage",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

import { LeadsError } from "../leads/leads-client";
import { BasisSheet, basisFacts, minutesWords } from "./leakage-basis";
import { changedOnly, LeakageSettingsSheet } from "./leakage-settings";
import type {
  LeakageBasis,
  LeakageReport,
  LeakageSettings,
} from "./leakage-types";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Made-up numbers.
const BASIS: LeakageBasis = {
  start: "2026-08-01",
  end: "2026-10-30",
  outcome_days: 45,
  leads: 1200,
  paid: 90,
  not_paid: 700,
  no_result: 410,
  not_leads: 40,
  from_file: 260,
  calls: 900,
  calls_heard: 610,
  calls_rated: 500,
  need: 60,
  have: 790,
  hours: {
    set: true,
    days: [0, 1, 2, 3, 4, 5],
    start: "10:00",
    end: "19:00",
    days_off: [],
  },
  first_call_minutes: 60,
  first_call_set: true,
  grace_minutes: 90,
  quiet_days: 7,
  routine_tries: null,
  value: 45_000,
  value_from: "own",
  value_deals: 90,
  cut: false,
};
const SAVED: LeakageSettings = {
  schema: "lead-desk/1",
  revision: 3,
  outcome_days: 45,
  grace_minutes: 60,
  quiet_days: 7,
  routine_tries: null,
  typical_deal: null,
  hours: BASIS.hours,
  can_manage: true,
};
const report = (part: Partial<LeakageBasis> = {}, can_manage = true) =>
  ({ basis: { ...BASIS, ...part }, can_manage }) as LeakageReport;
const words = (part: Partial<LeakageBasis> = {}) =>
  Object.fromEntries(
    basisFacts({ ...BASIS, ...part }).map(({ key, title, notes }) => [
      key,
      [title, ...notes].join(" "),
    ]),
  );

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  address.query = "";
  window.history.replaceState(null, "", "/reports/leakage");
  settings.read.mockResolvedValue(SAVED);
  settings.save.mockImplementation(
    async (_revision: number, change: object) => ({
      ...SAVED,
      ...change,
      revision: 4,
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const feature = <T extends HTMLElement>(name: string) =>
  document.querySelector<T>(`[data-sx-feature="${name}"]`)!;
const until = async (ready: () => boolean) => {
  for (let turn = 0; turn < 80 && !ready(); turn += 1)
    await act(async () => new Promise((done) => setTimeout(done, 20)));
};
const press = (item: HTMLElement) => act(async () => item.click());

it("answers a doubting owner in order, in the server's own figures", () => {
  expect(basisFacts(BASIS).map((fact) => fact.key)).toEqual([
    "leads",
    "time",
    "results",
    "late",
    "value",
    "left_out",
    "calls",
  ]);
  const said = words();
  expect(said.leads).toContain("1,200 leads");
  expect(said.leads).toContain("1 Aug");
  expect(said.leads).toContain("30 Oct");
  expect(said.time).toContain("45 days to buy");
  expect(said.results).toBe("790 have a result");
  expect(said.late).toContain("First call within 1 h");
  expect(said.late).toContain("Mon–Sat, 10:00 am to 7:00 pm");
  expect(said.late).toContain("1 h 30 min late");
  expect(said.value).toContain("₹45,000 a sale");
  expect(said.value).toContain("your last 90 sales");
  expect(said.left_out).toContain("40 leads");
  expect(said.left_out).toContain("260 leads from a file");
  expect(said.calls).toContain("610 of 900 calls heard");
});

it("says what is missing instead of a zero", () => {
  const few = words({
    have: 12,
    value: null,
    value_from: null,
    value_deals: 2,
    not_leads: 0,
    from_file: 0,
    calls: 0,
    first_call_set: false,
    hours: { ...BASIS.hours, set: false },
  });
  expect(few.results).toContain("₹ can show from 60 results.");
  expect(few.value).toContain("No value for one sale yet");
  expect(few.value).not.toContain("₹0");
  expect(few.late).toContain("Work hours aren't set");
  expect(few.late).toContain("you have not set your own time");
  // A part the company has nothing of is not listed.
  expect(few).not.toHaveProperty("left_out");
  expect(few).not.toHaveProperty("calls");
  expect(words({ value_from: "typical" }).value).toContain("amount you set");
  expect(
    words({ value_from: "typical", value_stays: true, value_earned: true })
      .value,
  ).toContain("what you earn on one sale");
  // The company has not said what it sells: the amount counts for good all the
  // same, and nobody says that it is what it earns.
  const set = words({ value_from: "typical", value_stays: true }).value;
  expect(set).toContain("The amount you set for one sale.");
  expect(set).not.toContain("until 5 sales");
  expect(minutesWords(45)).toBe("45 min");
  expect(minutesWords(120)).toBe("2 h");
});

it("offers Change to those who manage, and to nobody else", async () => {
  await act(async () =>
    root.render(
      <BasisSheet report={report({}, false)} open onClose={() => {}} />,
    ),
  );
  expect(document.body.textContent).toContain("How we work this out");
  expect(feature("leakage_basis_change")).toBeNull();
  await act(async () =>
    root.render(<BasisSheet report={report()} open onClose={() => {}} />),
  );
  await press(feature("leakage_basis_change"));
  await until(() => feature("leakage_settings_save") !== null);
  expect(settings.read).toHaveBeenCalled();
});

it("opens its settings from Home's address once, and takes that off the address", async () => {
  address.query = "basis=1&change=1&person=one";
  window.history.replaceState(
    null,
    "",
    "/reports/leakage?basis=1&change=1&person=one",
  );
  await act(async () =>
    root.render(<BasisSheet report={report()} open onClose={() => {}} />),
  );
  await until(() => feature("leakage_settings_sale") !== null);
  expect(feature("leakage_settings_sale")).not.toBeNull();
  // What Home's estimate stands on is not what this report counts with.
  expect(document.body.textContent).toContain(
    "Your own average counts now, here and on Home: ₹45,000.",
  );
  expect(window.location.search).toBe("?person=one");
});

it("says which figure one sale is counted with, until the company sets its own", async () => {
  await act(async () =>
    root.render(
      <LeakageSettingsSheet
        open
        onClose={() => {}}
        basis={{ value: 45_000, value_from: "own", value_stays: true }}
      />,
    ),
  );
  await until(() => feature("leakage_settings_sale") !== null);
  expect(document.body.textContent).toContain(
    "Your own average counts until you set it, here and on Home: ₹45,000.",
  );
});

it("sends only what was changed, on the revision it read", async () => {
  expect(
    changedOnly(SAVED, {
      outcome_days: 45,
      quiet_days: 10,
      typical_deal: 0,
      routine_tries: 0,
      days_off: [],
    }),
  ).toEqual({ quiet_days: 10 });

  const onSaved = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <LeakageSettingsSheet open onClose={onClose} onSaved={onSaved} />,
    ),
  );
  await until(
    () => !feature("leakage_settings_sheet")?.querySelector("[inert]"),
  );
  const save = feature<HTMLButtonElement>("leakage_settings_save");
  expect(save.disabled).toBe(true);
  await press(
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="leakage_settings_outcome_days"]',
      ),
    ].find((item) => item.textContent === "30")!,
  );
  expect(save.disabled).toBe(false);
  await press(save);
  expect(settings.save).toHaveBeenCalledWith(3, { outcome_days: 30 });
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("saves other changes beside a sale that is bigger than this form takes", async () => {
  settings.read.mockResolvedValue({ ...SAVED, typical_deal: 250_000_000 });
  await act(async () =>
    root.render(<LeakageSettingsSheet open onClose={vi.fn()} />),
  );
  await until(
    () => !feature("leakage_settings_sheet")?.querySelector("[inert]"),
  );
  await press(
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="leakage_settings_outcome_days"]',
      ),
    ].find((item) => item.textContent === "30")!,
  );
  await press(feature("leakage_settings_save"));
  expect(settings.save).toHaveBeenCalledWith(3, { outcome_days: 30 });
});

it("keeps a person's changes when somebody saved first, on the new revision", async () => {
  settings.save.mockRejectedValueOnce(
    new LeadsError("Someone changed these settings. Try again.", 409),
  );
  const onClose = vi.fn();
  await act(async () =>
    root.render(<LeakageSettingsSheet open onClose={onClose} />),
  );
  await until(
    () => !feature("leakage_settings_sheet")?.querySelector("[inert]"),
  );
  settings.read.mockResolvedValue({ ...SAVED, revision: 9, quiet_days: 14 });
  await press(
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="leakage_settings_outcome_days"]',
      ),
    ].find((item) => item.textContent === "60")!,
  );
  await press(feature("leakage_settings_save"));
  expect(onClose).not.toHaveBeenCalled();
  expect(said.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Not saved",
      message: "Someone changed these settings. Try again.",
    }),
  );
  await until(() => document.body.textContent!.includes("14 days"));
  await press(feature("leakage_settings_save"));
  expect(settings.save).toHaveBeenLastCalledWith(9, { outcome_days: 60 });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("lets a person try again when the newest settings don't come after a clash, and keeps what was typed", async () => {
  settings.save.mockRejectedValueOnce(
    new LeadsError("Someone changed these settings. Try again.", 409),
  );
  await act(async () =>
    root.render(<LeakageSettingsSheet open onClose={() => {}} />),
  );
  await until(
    () => !feature("leakage_settings_sheet")?.querySelector("[inert]"),
  );
  await press(
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="leakage_settings_outcome_days"]',
      ),
    ].find((item) => item.textContent === "60")!,
  );
  settings.read.mockRejectedValueOnce(new Error("offline"));
  await press(feature("leakage_settings_save"));
  await until(() => feature("leakage_settings_again") !== null);
  // Nothing is saved over values nobody has seen here.
  expect(feature("leakage_settings_save")).toBeNull();
  const chosen = () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="leakage_settings_outcome_days"]',
      ),
    ].find((item) => item.getAttribute("aria-pressed") === "true")?.textContent;
  expect(chosen()).toBe("60");

  settings.read.mockResolvedValue({ ...SAVED, revision: 9 });
  await press(feature("leakage_settings_again"));
  await until(() => feature("leakage_settings_save") !== null);
  expect(chosen()).toBe("60");
  await press(feature("leakage_settings_save"));
  expect(settings.save).toHaveBeenLastCalledWith(9, { outcome_days: 60 });
});

it("says it did not load, and reads again", async () => {
  settings.read.mockRejectedValueOnce(new Error("offline"));
  await act(async () =>
    root.render(<LeakageSettingsSheet open onClose={() => {}} />),
  );
  await until(() =>
    document.body.textContent!.includes("Nothing was changed."),
  );
  expect(feature("leakage_settings_save")).toBeNull();
  const again = [...document.querySelectorAll("button")].find((item) =>
    /again/i.test(item.textContent ?? ""),
  )!;
  await press(again);
  await until(() => feature("leakage_settings_save") !== null);
  expect(settings.read).toHaveBeenCalledTimes(2);
});

it("leaves out days and hours the answer doesn't have", () => {
  const said = words({
    start: "",
    end: "",
    hours: { ...BASIS.hours, start: "", end: "" },
  });
  expect(said.leads).toBe("1,200 leads Newer ones still have time to buy.");
  expect(said.late).not.toContain("work hours");
  expect(said.late).toContain("7 days without contact is quiet.");
});
