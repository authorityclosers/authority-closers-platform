import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  call,
  confirmMatches,
  readAds,
  readQuality,
  retryEvent,
  saveDestination,
  type AdsView,
  type ProviderView,
} from "../../leads/journey/journey-client";
import { LeadsError } from "../../leads/leads-client";
import { resetBackCloseForTests } from "../../ui/back-close";
import { AdPlaces } from "./ad-places";
import { placeLine, placeState, repairWords } from "./ad-places-model";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const notes = vi.hoisted(() => vi.fn());
vi.mock("../../notice-center", () => ({ notify: notes }));
vi.mock("../../leads/journey/journey-client", async (original) => ({
  ...(await original<typeof import("../../leads/journey/journey-client")>()),
  call: vi.fn(),
  readAds: vi.fn(),
  readQuality: vi.fn(),
  saveDestination: vi.fn(),
  confirmMatches: vi.fn(),
  retryEvent: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const match = (key: string, label: string, change: object = {}) => ({
  stageKey: key,
  stageLabel: label,
  kind: "interested" as const,
  milestone: "qualified",
  suggested: label,
  saved: label,
  state: "on" as const,
  words: null,
  ...change,
});
const provider = (change: Partial<ProviderView> = {}): ProviderView => ({
  id: "meta",
  name: "Meta",
  brand: "meta",
  naming: "stage",
  learns: "Meta's ads learn which leads become customers.",
  reaches: "Leads from your forms.",
  destinationWords: "dataset",
  manualDestination: null,
  connectPath: "/v1/lead-desk/meta/connect",
  available: true,
  configured: true,
  connected: true,
  destination: { id: "111", name: "Fictional Homes" },
  on: true,
  testCode: null,
  since: null,
  matches: [match("hot", "Interested"), match("won", "Won")],
  needsCheck: 0,
  confirmedAt: "2026-12-20T09:00:00Z",
  counts: { delivered: 12 },
  lastDeliveredAt: null,
  waitingOn: null,
  ...change,
});
const event = (change: object = {}) => ({
  id: "e1",
  provider: "meta",
  leadId: "l1",
  leadName: "Neha Kapoor",
  stageLabel: "Interested",
  eventName: "Interested",
  status: "delivered" as const,
  attempts: 1,
  eventTime: new Date(Date.now() - 12 * 60_000).toISOString(),
  deliveredAt: null,
  error: null,
  test: false,
  ...change,
});
const ads = (
  providers: ProviderView[],
  recent: AdsView["recent"] = [],
): AdsView => ({ version: 7, providers, recent, settling: 0, sendsAt: null });

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  resetBackCloseForTests();
  window.history.replaceState(null, "", "/settings/stages?ads=1");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readQuality).mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
let visits = 0;
/** Opens the page anew each time. */
const show = async (view: AdsView) => {
  vi.mocked(readAds).mockResolvedValue(view);
  visits += 1;
  await act(async () => root.render(<AdPlaces key={visits} version={3} />));
  await settle();
};
const on = (feature: string) =>
  host.querySelectorAll<HTMLElement>(`[data-sx-feature="${feature}"]`);
const tap = async (feature: string, at = 0) => {
  const item = on(feature)[at];
  expect(item, feature).toBeDefined();
  await act(async () => item.click());
  await settle();
};
const type = async (feature: string, value: string, at = 0) => {
  const input = on(feature)[at] as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
/** The filled green buttons in sight: never two at once. */
const greens = () =>
  [...host.querySelectorAll('[class*="go"]')].filter((item) =>
    /(^|_)go(_|$|\s)/.test(item.className),
  ).length;

it("says who learns, what went last and that it was taken", async () => {
  await show(ads([provider()], [event()]));
  expect(host.querySelector("h2")?.textContent).toBe(
    "Meta learns from your stages",
  );
  expect(on("ad_places_open")[0].textContent).toContain(
    "Interested, 12 min ago: Meta took it",
  );
});

it("knows how each platform stands", () => {
  const view = ads([]);
  const line = (change: Partial<ProviderView>) => {
    const item = provider(change);
    return [placeState(item), placeLine(item, view)];
  };
  expect(line({ connected: false })).toEqual(["connect", "Not connected"]);
  expect(line({ destination: null })).toEqual(["choose", "Pick the dataset"]);
  expect(line({ waitingOn: "Connect it again." })).toEqual([
    "fault",
    "Needs you",
  ]);
  expect(line({ on: false })).toEqual(["off", "Switched off"]);
  expect(line({ needsCheck: 2 })).toEqual(["check", "2 stages to check"]);
  // On, and honest that nothing went.
  expect(line({})).toEqual(["on", "On, nothing went yet"]);
});

it("a fault says what to do, with its one repair", async () => {
  await show(
    ads([
      provider({
        waitingOn:
          "Meta ended the connection. Continue with Meta again to keep sending stages.",
        matches: [match("hot", "Interested", { state: "new" })],
        needsCheck: 1,
      }),
    ]),
  );
  expect(host.querySelector("h2")?.textContent).toBe("Meta needs you");
  await tap("ad_places_open");
  expect(on("ad_places_connect")[0].getAttribute("href")).toBe(
    "/v1/lead-desk/meta/connect",
  );
  expect(on("ad_places_connect")[0].textContent).toBe("Connect Meta again");
  expect(greens()).toBe(1);
});

it("connects a platform that is not connected yet", async () => {
  await show(ads([provider({ connected: false, destination: null })]));
  expect(host.querySelector("h2")?.textContent).toBe(
    "Tell your ads who became a customer",
  );
  await tap("ad_places_open");
  expect(on("ad_places_connect")[0].textContent).toBe("Connect Meta");
  expect(on("ad_places_on")).toHaveLength(0);
});

it("switches sending off and on, keeping the place and the test", async () => {
  await show(ads([provider({ testCode: "TEST9" })]));
  vi.mocked(saveDestination).mockResolvedValue(ads([provider({ on: false })]));
  await tap("ad_places_open");
  await tap("ad_places_on");
  expect(saveDestination).toHaveBeenCalledWith("meta", {
    destinationId: "111",
    destinationName: "Fictional Homes",
    on: false,
    testCode: "TEST9",
  });
  expect(host.textContent).toContain("Switched off");
});

it("says why Meta's sign-in didn't open in the app", async () => {
  vi.stubGlobal("SXComputer", {});
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { detail: "Ask your owner to connect Meta." },
      { status: 403 },
    ),
  );
  await show(ads([provider({ connected: false, destination: null })]));
  await tap("ad_places_open");
  await tap("ad_places_connect");
  await vi.waitFor(() =>
    expect(notes).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Meta didn't finish connecting",
        message: "Ask your owner to connect Meta.",
      }),
    ),
  );
  vi.unstubAllGlobals();
});

it("a slow reading never brings back the switch from before a save", async () => {
  let answer: (view: AdsView) => void = () => undefined;
  await show(ads([provider()]));
  vi.mocked(readAds).mockReturnValue(new Promise((next) => (answer = next)));
  vi.mocked(saveDestination).mockResolvedValue(ads([provider({ on: false })]));
  await tap("ad_places_open");
  await act(async () => root.render(<AdPlaces key={visits} version={4} />));
  await tap("ad_places_on");
  await act(async () => answer(ads([provider()])));
  await settle();
  expect(on("ad_places_open")[0].textContent).toContain("Switched off");
});

it("agrees to a new stage, and changes a name", async () => {
  const first = ads([
    provider({
      matches: [
        match("hot", "Interested", { state: "new", saved: null }),
        match("won", "Won"),
      ],
      needsCheck: 1,
    }),
  ]);
  await show(first);
  vi.mocked(confirmMatches).mockResolvedValue(ads([provider()]));
  await tap("ad_places_open");
  expect(greens()).toBe(1);
  await tap("ad_places_agree");
  expect(confirmMatches).toHaveBeenCalledWith("meta", 7, { hot: "Interested" });
  await tap("ad_places_names_edit");
  await type("ad_places_name", "Keen", 0);
  await type("ad_places_name", "", 1);
  await tap("ad_places_names_save");
  expect(confirmMatches).toHaveBeenLastCalledWith("meta", 7, {
    hot: "Keen",
    won: null,
  });
});

it("sends a refused stage again", async () => {
  await show(ads([provider()], [event({ status: "rejected" })]));
  expect(on("ad_places_open")[0].textContent).toContain("Meta refused it");
  vi.mocked(retryEvent).mockResolvedValue(
    ads([provider()], [event({ status: "pending" })]),
  );
  await tap("ad_places_open");
  await tap("ad_places_retry");
  expect(retryEvent).toHaveBeenCalledWith("e1");
  expect(host.textContent).toContain("On its way");
});

it("sends it once on a double tap", async () => {
  await show(ads([provider()], [event({ status: "rejected" })]));
  let answer: (view: AdsView) => void = () => undefined;
  vi.mocked(retryEvent).mockImplementation(
    () => new Promise((done) => (answer = done)),
  );
  await tap("ad_places_open");
  await tap("ad_places_retry");
  await tap("ad_places_retry");
  expect(retryEvent).toHaveBeenCalledTimes(1);
  await act(async () =>
    answer(ads([provider()], [event({ status: "pending" })])),
  );
});

it("reads again when the stages changed meanwhile, so the next tap can be saved", async () => {
  const fresh = match("hot", "Interested", { state: "new", saved: null });
  await show(ads([provider({ matches: [fresh] })]));
  await tap("ad_places_open");
  await tap("ad_places_names_edit");
  vi.mocked(confirmMatches).mockRejectedValueOnce(
    new LeadsError("The stages changed just now.", 409),
  );
  vi.mocked(readAds).mockResolvedValue({
    ...ads([provider({ matches: [fresh, match("won", "Won")] })]),
    version: 8,
  });
  await tap("ad_places_names_save");
  // Still being edited: every name as it stands, none emptied.
  vi.mocked(confirmMatches).mockResolvedValue(ads([provider()]));
  await tap("ad_places_names_save");
  expect(confirmMatches).toHaveBeenLastCalledWith("meta", 8, {
    hot: "Interested",
    won: "Won",
  });
});

const google = (change: Partial<ProviderView> = {}) =>
  provider({
    id: "google_ads",
    name: "Google Ads",
    brand: "googleads",
    naming: "standard",
    destinationWords: "account",
    connectPath: "/v1/lead-desk/google/connect",
    ...change,
  });
const SETUP = "/reports/campaigns?google=choose";

it("asks Google's account and statement on Campaigns, never here", async () => {
  await show(ads([google({ connected: false, destination: null })]));
  await tap("ad_places_open");
  expect(on("ad_places_setup")[0].getAttribute("href")).toBe(SETUP);
  await show(ads([google({ destination: null })]));
  await tap("ad_places_open");
  expect(on("ad_places_setup")[0].textContent).toBe("Pick the account");
  expect(on("ad_places_start")).toHaveLength(0);
  // Switched on: the server refuses it without the statement, so that is asked first.
  await show(ads([google({ on: false })]));
  await tap("ad_places_open");
  await tap("ad_places_on");
  expect(push).toHaveBeenCalledWith(SETUP);
  expect(saveDestination).not.toHaveBeenCalled();
  // Off needs nothing more.
  vi.mocked(saveDestination).mockResolvedValue(ads([google({ on: false })]));
  await show(ads([google()]));
  await tap("ad_places_open");
  await tap("ad_places_on");
  expect(saveDestination).toHaveBeenCalledWith(
    "google_ads",
    expect.objectContaining({ on: false }),
  );
});

it("gives each of Google's faults its own repair", () => {
  const repair = (waitingOn: string) => repairWords(google({ waitingOn }));
  expect(
    repair(
      "Continue with Google again and allow Sales XRay to manage conversions.",
    ),
  ).toBe("Connect Google Ads again");
  for (const words of [
    "Say that the people on your forms are told, then your stages can go to Google.",
    "Switch Google off and on again: its conversion actions are made anew.",
  ])
    expect(repair(words), words).toBe("Set up Google Ads again");
  // Only Google's own page can do this.
  expect(
    repair(
      "In Google Ads, open Goals, then Settings, and accept the customer data terms.",
    ),
  ).toBeNull();
});

it("starts and stops a test in one step", async () => {
  await show(ads([provider()]));
  vi.mocked(saveDestination).mockResolvedValue(
    ads([provider({ testCode: "TEST12" })]),
  );
  await tap("ad_places_open");
  await type("ad_places_test_code", "TEST12");
  await tap("ad_places_test_start");
  expect(saveDestination).toHaveBeenLastCalledWith(
    "meta",
    expect.objectContaining({ testCode: "TEST12", on: true }),
  );
  expect(host.textContent).toContain("Test TEST12 is on");
  await tap("ad_places_test_stop");
  expect(saveDestination).toHaveBeenLastCalledWith(
    "meta",
    expect.objectContaining({ testCode: null }),
  );
});

it("makes a new place at Meta when there is none, then sends there", async () => {
  await show(ads([provider({ destination: null, on: false })]));
  vi.mocked(call)
    .mockResolvedValueOnce({
      adAccounts: [
        { id: "a1", name: "Account one" },
        { id: "a2", name: "Account two" },
      ],
      datasets: [],
    })
    .mockResolvedValueOnce({ id: "new1", name: "Sales XRay lead stages" });
  vi.mocked(saveDestination).mockResolvedValue(ads([provider()]));
  await tap("ad_places_open");
  expect(greens()).toBe(1);
  await tap("ad_places_new_make");
  expect(vi.mocked(call).mock.calls[1]).toEqual([
    "/meta/datasets",
    {
      method: "POST",
      body: JSON.stringify({
        adAccountId: "a1",
        name: "Sales XRay lead stages",
      }),
    },
  ]);
  await tap("ad_places_start");
  expect(saveDestination).toHaveBeenCalledWith("meta", {
    destinationId: "new1",
    destinationName: "Sales XRay lead stages",
    on: true,
    testCode: null,
  });
});

it("takes a number by hand where the platform has no list", async () => {
  await show(
    ads([
      provider({
        id: "microsoft_ads",
        name: "Microsoft Ads",
        naming: "standard",
        destinationWords: "account",
        manualDestination: "Your account number",
        destination: null,
      }),
    ]),
  );
  vi.mocked(call).mockResolvedValueOnce([]);
  vi.mocked(saveDestination).mockResolvedValue(ads([provider()]));
  await tap("ad_places_open");
  await type("ad_places_number", "4455");
  await tap("ad_places_start");
  expect(saveDestination).toHaveBeenCalledWith(
    "microsoft_ads",
    expect.objectContaining({
      destinationId: "4455",
      destinationName: "account 4455",
    }),
  );
});

it("says when the platforms could not be read", async () => {
  vi.mocked(readAds).mockRejectedValue(new Error("no"));
  await act(async () => root.render(<AdPlaces version={3} />));
  await settle();
  expect(host.textContent).toContain("Your ad platforms didn't load.");
  vi.mocked(readAds).mockResolvedValue(ads([provider()]));
  await tap("ad_places_again");
  expect(on("ad_places_open")).toHaveLength(1);
});

it("does not say a platform learns before anybody agreed to a name", async () => {
  await show(
    ads([
      provider({
        needsCheck: 1,
        matches: [match("hot", "Interested", { saved: null, state: "new" })],
      }),
    ]),
  );
  expect(host.querySelector("h2")?.textContent).toBe("Meta waits for your yes");
});

it("says a refused stage first, never in green", async () => {
  await show(ads([provider()], [event({ status: "rejected" })]));
  expect(host.querySelector("h2")?.textContent).toBe(
    "Meta refused the last stage",
  );
  expect(
    on("ad_places_open")[0].querySelector("small")?.getAttribute("data-tone"),
  ).toBe("problem");
});

it("offers the list of places again when it did not load", async () => {
  vi.mocked(call).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await show(ads([provider({ destination: null, on: false, matches: [] })]));
  await tap("ad_places_open");
  expect(host.textContent).toContain("Your Meta datasets didn't load.");
  vi.mocked(call).mockResolvedValue({
    adAccounts: [],
    datasets: [{ id: "7", name: "Fictional Homes" }],
  });
  await tap("ad_places_list_again");
  expect(host.textContent).toContain("Fictional Homes");
});
