import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrganisationStages } from "./stages";
import { notify } from "../../notice-center";
import { LeadsError } from "../../leads/leads-client";
import {
  OVERLAY_DEPTH_KEY,
  OVERLAY_FORWARD_EVENT,
  resetBackCloseForTests,
} from "../../ui/back-close";
import {
  applyTemplate,
  previewTemplate,
  readAds,
  readJourney,
  readPipelines,
  readTemplates,
  saveStages,
  type AdsView,
  type TemplatePreview,
} from "../../leads/journey/journey-client";
vi.mock("../../notice-center", () => ({ notify: vi.fn() }));
vi.mock("./ad-places", () => ({
  AdPlaces: () => <div>Ad platform settings</div>,
}));
vi.mock("../../leads/journey/journey-client", async (original) => ({
  ...(await original<typeof import("../../leads/journey/journey-client")>()),
  readJourney: vi.fn(),
  readPipelines: vi.fn(),
  readTemplates: vi.fn(),
  readAds: vi.fn(),
  saveStages: vi.fn(),
  previewTemplate: vi.fn(),
  applyTemplate: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const stage = (
  key: string,
  label: string,
  kind: string,
  milestone: string,
  leads = 0,
  extra: object = {},
) => ({
  key,
  label,
  kind,
  kindWords: kind,
  milestone,
  meaning: milestone,
  archived: false,
  origin: "saved",
  leads,
  visible: true,
  color: null,
  coldLabel: null,
  ...extra,
});
const view = {
  version: 3,
  industry: null,
  savedAt: null,
  savedBy: null,
  canEdit: true,
  kinds: {},
  meanings: {},
  stages: [
    stage("new", "Enquiry", "new", "lead", 1, { coldLabel: "Fresh list" }),
    stage("talk", "Talking", "follow_up", "contacted", 2),
    stage("nc", "No answer", "not_connected", "unreachable"),
    stage("visit", "Visit", "interested", "appointment_booked"),
    stage("won", "Won", "won", "won", 3),
    stage("lost", "Lost", "lost", "lost", 1),
  ],
};
/** Meta, connected and on, hearing "Qualified" for Visit. */
const adsWith = (change: object = {}) =>
  ({
    version: 3,
    settling: 0,
    sendsAt: null,
    recent: [],
    providers: [
      {
        id: "meta",
        name: "Meta",
        brand: "meta",
        naming: "stage",
        learns: "",
        reaches: "",
        destinationWords: "dataset",
        available: true,
        configured: true,
        connected: true,
        destination: { id: "1", name: "Homes" },
        on: true,
        testCode: null,
        since: null,
        needsCheck: 0,
        confirmedAt: null,
        counts: {},
        lastDeliveredAt: null,
        waitingOn: null,
        matches: [
          {
            stageKey: "visit",
            stageLabel: "Visit",
            kind: "interested",
            milestone: "appointment_booked",
            suggested: "Visit",
            saved: "Qualified",
            state: "on",
            words: null,
          },
        ],
        ...change,
      },
    ],
  }) as AdsView;
const copy = () => JSON.parse(JSON.stringify(view));
const recommended = (labels: string[]) => [
  {
    id: "recommended",
    name: "Recommended",
    blurb: "",
    icon: "spark",
    stages: labels.map((label) => ({
      label,
      kind: "new" as const,
      milestone: "lead",
    })),
  },
];
/** A phone, unless a test asks for a computer. */
const width = (desk: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 900px") ? desk : !desk,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
beforeEach(() => {
  width(false);
  resetBackCloseForTests();
  window.history.replaceState(null, "", "/organisation?tab=leads&part=stages");
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readJourney).mockResolvedValue(copy());
  vi.mocked(readPipelines).mockResolvedValue({
    pipelines: [],
    sources: {},
    canEdit: true,
  });
  vi.mocked(readTemplates).mockResolvedValue(recommended(["New Lead"]));
  vi.mocked(saveStages).mockResolvedValue({ ...copy(), version: 4 });
  vi.mocked(readAds).mockResolvedValue(adsWith());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === name || item.textContent === name,
  );
// Saves run one after another on a promise chain: let it finish.
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
async function tap(name: string, item = button(name)) {
  expect(item, name).toBeDefined();
  await act(async () => item!.click());
  await settle();
}
async function enter(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      (input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement
        : HTMLInputElement
      ).prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** A stage on the road or beside it, by its name. */
const step = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("ol button, ul button")].find(
    (item) =>
      item.getAttribute("aria-haspopup") === "dialog" &&
      item.getAttribute("aria-label")?.split(", ")[0] === name,
  );
const open = (name: string) => tap(name, step(name));
const door = () =>
  [...host.querySelectorAll("button")].find(
    (item) => item.querySelector("b")?.textContent === "Where your stages go",
  );
const road = () =>
  [
    ...host.querySelectorAll(
      '[aria-label="Your lead stages"] > li > [aria-haspopup]',
    ),
  ]
    .map((item) => item.getAttribute("aria-label")!)
    .reverse();
const coldField = () =>
  [...host.querySelectorAll("label")]
    .find((item) => item.textContent?.startsWith("Name on cold leads"))!
    .querySelector("input")!;
const nameField = () =>
  host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Stage name"]')!;
const shows = () =>
  host.querySelector<HTMLInputElement>('input[role="switch"]')!;
const sent = () => vi.mocked(saveStages).mock.calls.at(-1)!;
const byKey = (key: string) => sent()[1].find((item) => item.key === key);
const render = async () => {
  await act(async () => root.render(<OrganisationStages />));
  await settle();
};

it("says it is loading as a status, in the road's own shape", async () => {
  // axe aria-prohibited-attr, 8 Nov 2026: a label on a plain div.
  vi.mocked(readJourney).mockReturnValue(new Promise<never>(() => {}));
  await render();
  const loader = host.querySelector('[aria-label="Loading lead stages"]');
  expect(loader?.getAttribute("role")).toBe("status");
  expect(loader?.getAttribute("aria-busy")).toBe("true");
  expect(loader?.querySelectorAll("[data-ghost] > div")).toHaveLength(6);
});

it("comes back from Ad platforms to the stages, not out of the page", async () => {
  await render();
  await tap("Where your stages go", door());
  expect(host.textContent).toContain("Ad platform settings");
  // The phone's Back lands on the entry under it.
  expect(window.history.state?.[OVERLAY_DEPTH_KEY]).toBe(1);
  // A reload there stays there.
  expect(new URLSearchParams(window.location.search).get("ads")).toBe("1");
  await act(async () => {
    window.history.replaceState({ [OVERLAY_DEPTH_KEY]: 0 }, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await settle();
  expect(host.textContent).not.toContain("Ad platform settings");
  expect(host.textContent).toContain("Enquiry");
  expect(new URLSearchParams(window.location.search).has("ads")).toBe(false);
});

it("draws one road with the people on it, the closed stages beside it", async () => {
  await render();
  expect(host.querySelector("h2")?.textContent).toBe("Lead stages");
  for (const word of ["journey", "pipeline", "milestone", "template"])
    expect(host.textContent?.toLowerCase()).not.toContain(word);
  // From the new lead at the foot to the sale on top.
  expect(road()).toEqual([
    "Enquiry, 1 person",
    "Talking, 2 people",
    "Visit, 0 people",
    "Won, 3 people",
  ]);
  expect(
    [...host.querySelectorAll('[aria-label="Off the road"] button')].map(
      (item) => item.getAttribute("aria-label"),
    ),
  ).toEqual(["No answer, 0 people", "Lost, 1 person"]);
  // Those who bought are not on the way any more.
  expect(host.textContent).toContain("3 people on the way");
  expect(host.textContent).toContain("3 became customers");
  // One figure on the step for each person.
  expect(step("Talking")!.querySelectorAll("circle")).not.toHaveLength(0);
  expect(step("Visit")!.querySelector("ellipse")).toBeNull();
});

it("draws at most nine on a step; the number says the rest", async () => {
  const many = copy();
  many.stages[1].leads = 1240;
  vi.mocked(readJourney).mockResolvedValue(many);
  await render();
  expect(step("Talking")!.querySelectorAll("ellipse")).toHaveLength(9);
  expect(step("Talking")!.textContent).toContain("1,240");
});

it("shows a seller the road without the company's numbers, and nothing to change", async () => {
  vi.mocked(readJourney).mockResolvedValue({ ...copy(), canEdit: false });
  await render();
  expect(road()).toEqual(["Enquiry", "Talking", "Visit", "Won"]);
  expect(host.textContent).not.toMatch(/\d/);
  expect(readAds).not.toHaveBeenCalled();
  expect(button("Add a stage")).toBeUndefined();
  expect(door()).toBeUndefined();
  await open("Visit");
  expect(host.textContent).toContain("appointment_booked");
  expect(nameField()).toBeNull();
  expect(button("Remove this stage")).toBeUndefined();
  expect(host.querySelector('input[role="switch"]')).toBeNull();
});

it("says what the team fills in, what each platform hears, and opens the people", async () => {
  const asked = copy();
  asked.stages[3].mustGive = ["meeting"];
  asked.stages[3].leads = 4;
  vi.mocked(readJourney).mockResolvedValue(asked);
  await render();
  expect(door()?.textContent).toContain("Meta hears them");
  await open("Visit");
  expect(host.textContent).toContain("The meeting's date, time and type");
  expect(host.textContent).toContain("Meta hears“Qualified”");
  expect(
    host
      .querySelector('[data-sx-feature="org_stages_people_open"]')
      ?.getAttribute("href"),
  ).toBe("/leads?tab=all&stage=visit&side=all");
});

it("leads to the ads from a stage when none hears it", async () => {
  vi.mocked(readAds).mockResolvedValue(adsWith({ on: false }));
  await render();
  expect(door()?.textContent).toContain("Tell your ads who became a customer");
  await open("Visit");
  await tap(
    "Tell your ads",
    [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.startsWith("Tell your ads"),
    ),
  );
  expect(host.textContent).toContain("Ad platform settings");
});

it("saves a new name only on Save and offers Undo", async () => {
  await render();
  await open("Talking");
  await enter(nameField(), "Visit booked");
  // Nothing reaches the server before Save (production 151).
  expect(saveStages).not.toHaveBeenCalled();
  expect(step("Visit booked")).toBeDefined();
  await tap("Save");
  expect(saveStages).toHaveBeenCalledTimes(1);
  expect(sent()[0]).toBe(3);
  expect(sent()[2]).toBe("main");
  expect(byKey("talk")).toMatchObject({
    label: "Visit booked",
    kind: "follow_up",
    milestone: "contacted",
  });
  const saved = vi
    .mocked(notify)
    .mock.calls.map(([notice]) => notice)
    .find((notice) => notice.action?.label === "Undo");
  expect(saved?.title).toBe("Stages saved");
  await act(async () => saved!.action!.run());
  await settle();
  expect(saveStages).toHaveBeenCalledTimes(2);
  // Undo saves the list as it was, on the version the first save made.
  expect(sent()[0]).toBe(4);
  expect(byKey("talk")?.label).toBe("Talking");
});

it("keeps the changes when they could not be saved, and saves them on the next tap", async () => {
  await render();
  await open("Talking");
  await enter(nameField(), "Visit booked");
  vi.mocked(saveStages).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await tap("Save");
  expect(vi.mocked(notify).mock.calls.at(-1)![0]).toMatchObject({
    title: "Not saved",
    message: "Check your connection and press Save again.",
  });
  expect(step("Visit booked")).toBeDefined();
  await tap("Save");
  expect(saveStages).toHaveBeenCalledTimes(2);
  expect(byKey("talk")?.label).toBe("Visit booked");
});

it("shows the newest list when somebody else saved it first", async () => {
  await render();
  await open("Talking");
  await enter(nameField(), "Visit booked");
  vi.mocked(saveStages).mockRejectedValueOnce(
    new LeadsError("Someone changed the stages just now.", 422),
  );
  const theirs = { ...copy(), version: 9 };
  theirs.stages[3].label = "Site visit";
  vi.mocked(readJourney).mockResolvedValue(theirs);
  await tap("Save");
  expect(vi.mocked(notify).mock.calls.at(-1)![0].message).toContain(
    "Someone else changed the stages just now",
  );
  expect(step("Site visit")).toBeDefined();
  expect(step("Talking")).toBeDefined();
  // The next change is made on their list, so it can be saved.
  await open("Talking");
  await enter(nameField(), "Visit booked");
  await tap("Save");
  expect(sent()[0]).toBe(9);
  expect(byKey("visit")?.label).toBe("Site visit");
});

it("blames nobody when its own save went in and only the answer was lost", async () => {
  await render();
  await open("Talking");
  await enter(nameField(), "Visit booked");
  vi.mocked(saveStages).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await tap("Save");
  const mine = { ...copy(), version: 4 };
  mine.stages[1].label = "Visit booked";
  vi.mocked(readJourney).mockResolvedValue(mine);
  vi.mocked(saveStages).mockRejectedValueOnce(
    new LeadsError("Someone changed the stages just now.", 422),
  );
  await tap("Save");
  expect(vi.mocked(notify).mock.calls.at(-1)![0]).toMatchObject({
    tone: "success",
    title: "Stages saved",
  });
  expect(step("Visit booked")).toBeDefined();
  expect(button("Save")).toBeUndefined();
});

it("says a name nobody agreed to is not heard yet", async () => {
  const [match] = adsWith().providers[0].matches;
  vi.mocked(readAds).mockResolvedValue(
    adsWith({
      needsCheck: 1,
      matches: [{ ...match, saved: null, state: "new" }],
    }),
  );
  await render();
  expect(door()?.textContent).toContain("Meta waits for your yes");
  await open("Visit");
  expect(host.textContent).toContain("Meta will hear, once you agree“Visit”");
});

it("says why a name can't be used, and keeps the stage's own", async () => {
  await render();
  await open("Talking");
  await enter(nameField(), "Visit");
  expect(host.textContent).toContain("Two stages have the same name");
  expect(step("Talking")).toBeDefined();
  expect(button("Save")).toBeUndefined();
  await enter(nameField(), "");
  expect(host.textContent).toContain("Give each stage a name.");
  expect(step("Talking")).toBeDefined();
});

it("never saves the letters before a name that is refused", async () => {
  await render();
  await open("Talking");
  for (const typed of ["Visi", "Visit"]) await enter(nameField(), typed);
  expect(host.textContent).toContain("Two stages have the same name");
  expect(nameField().value).toBe("Visit");
  expect(step("Talking")).toBeDefined();
  expect(button("Save")).toBeUndefined();
  for (const typed of ["Tal", "T", ""]) await enter(nameField(), typed);
  expect(host.textContent).toContain("Give each stage a name.");
  // Another change beside it is saved, with the stage's own name.
  await act(async () => shows().click());
  await tap("Save");
  expect(byKey("talk")).toMatchObject({ label: "Talking", visible: false });
});

it("Discard puts every change back without saving", async () => {
  await render();
  expect(button("Save")).toBeUndefined();
  await open("Talking");
  await act(async () => shows().click());
  await open("Visit");
  await tap("Put it before Talking");
  expect(road().map((item) => item.split(", ")[0])).toEqual([
    "Enquiry",
    "Visit",
    "Talking",
    "Won",
  ]);
  await tap("Discard");
  expect(saveStages).not.toHaveBeenCalled();
  expect(button("Save")).toBeUndefined();
  expect(road()).toEqual([
    "Enquiry, 1 person",
    "Talking, 2 people",
    "Visit, 0 people",
    "Won, 3 people",
  ]);
});

it("moves a stage along the road, never past the first, and the others keep their places", async () => {
  await render();
  await open("Talking");
  // The new leads stay at the foot.
  expect(button("Put it before Enquiry")).toBeUndefined();
  await tap("Put it after Visit");
  await tap("Save");
  expect(saveStages).toHaveBeenCalledTimes(1);
  expect(sent()[1].map((item) => item.key)).toEqual([
    "new",
    "visit",
    "nc",
    "talk",
    "won",
    "lost",
  ]);
});

it("moves a stage beside the road through the whole list", async () => {
  await render();
  await open("No answer");
  await tap("Put it before Talking");
  await tap("Save");
  expect(sent()[1].map((item) => item.key)).toEqual([
    "new",
    "nc",
    "talk",
    "visit",
    "won",
    "lost",
  ]);
});

it("previews either side and names the first stage on Cold", async () => {
  await render();
  // A phone: folded, so the road comes first; one tap opens it.
  expect(host.querySelector('[aria-label^="What sellers see on"]')).toBeNull();
  await tap("What sellers see");
  const preview = () =>
    host.querySelector('[aria-label^="What sellers see on"]')!.textContent;
  expect(preview()).toContain("Enquiry");
  expect(
    host.querySelector(
      '[aria-label^="What sellers see on"] small [data-stage-mark]',
    )?.nextElementSibling?.textContent,
  ).toContain("Enquiry");
  await tap("Cold");
  expect(preview()).toContain("Fresh list");
  expect(preview()).not.toContain("Enquiry");
  await open("Enquiry");
  await enter(coldField(), "Unworked");
  await tap("Save");
  expect(byKey("new")).toMatchObject({
    label: "Enquiry",
    coldLabel: "Unworked",
  });
});

it("keeps unsaved changes on this device until Save or Discard", async () => {
  // The QA robot, 8 Nov 2026: a refresh lost what had been changed.
  await render();
  await open("Talking");
  await act(async () => shows().click());
  await act(async () => root.unmount());
  window.history.replaceState(null, "", "/organisation?tab=leads&part=stages");
  root = createRoot(host);
  await render();
  expect(button("Save")).toBeDefined();
  expect(step("Talking")?.getAttribute("aria-label")).toBe(
    "Talking, 2 people, hidden from sellers",
  );
  await tap("Discard");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  expect(button("Save")).toBeUndefined();
  expect(step("Talking")?.getAttribute("aria-label")).toBe("Talking, 2 people");
});

it("drops kept changes made on a list that has been saved since", async () => {
  await render();
  await open("Talking");
  await act(async () => shows().click());
  await act(async () => root.unmount());
  vi.mocked(readJourney).mockResolvedValue({ ...copy(), version: 9 });
  root = createRoot(host);
  await render();
  expect(button("Save")).toBeUndefined();
});

it("keeps the Cold name as it is typed, when the sheet closes without leaving the field", async () => {
  await render();
  await open("Enquiry");
  await enter(coldField(), "Walk-ins");
  // Back or Escape closes the sheet with the field still focused: no blur comes.
  const sheet = coldField().closest("dialog")!;
  await act(async () =>
    sheet.dispatchEvent(new Event("cancel", { cancelable: true })),
  );
  await settle();
  await open("Enquiry");
  expect(coldField().value).toBe("Walk-ins");
  expect(button("Save")).toBeDefined();
});

it("puts the open sheet in the address and opens the one named there", async () => {
  await render();
  await open("Visit");
  // Written once the sheet's own Back entry is there.
  for (let i = 0; i < 10 && !window.location.search.includes("stage="); i++)
    await settle();
  expect(new URLSearchParams(window.location.search).get("stage")).toBe(
    "visit",
  );
  await act(async () => root.unmount());
  await settle();
  // A refresh, or a link, with ?stage= opens that stage.
  window.history.replaceState(
    null,
    "",
    "/organisation?tab=leads&part=stages&stage=talk",
  );
  root = createRoot(host);
  await render();
  expect(nameField().value).toBe("Talking");
});

it("opens the sheet again when Forward lands on its entry", async () => {
  await render();
  expect(nameField()).toBeNull();
  window.history.replaceState(
    null,
    "",
    "/organisation?tab=leads&part=stages&stage=visit",
  );
  const forward = new Event(OVERLAY_FORWARD_EVENT, { cancelable: true });
  await act(async () => window.dispatchEvent(forward));
  await settle();
  expect(forward.defaultPrevented).toBe(true);
  expect(nameField().value).toBe("Visit");
});

it("opens a stage whose id is new, not the New stage sheet", async () => {
  // Dev's first stage is keyed "new" (the robot's flow, 8 Nov 2026).
  window.history.replaceState(
    null,
    "",
    "/organisation?tab=leads&part=stages&stage=new",
  );
  await render();
  expect(nameField().value).toBe("Enquiry");
  expect(
    document.querySelector('input[aria-label="New stage name"]'),
  ).toBeNull();
});

it("keeps a new stage's name as typed", async () => {
  await render();
  await tap("Add a stage");
  await tap("Your own");
  const name = document.querySelector<HTMLInputElement>(
    'input[aria-label="New stage name"]',
  )!;
  await enter(name, "Site visit");
  await act(async () => root.unmount());
  window.history.replaceState(
    null,
    "",
    "/organisation?tab=leads&part=stages&add=stage",
  );
  root = createRoot(host);
  await render();
  expect(
    document.querySelector<HTMLInputElement>(
      'input[aria-label="New stage name"]',
    )?.value,
  ).toBe("Site visit");
});

it("hides a stage from sellers, never the first one", async () => {
  await render();
  await open("Enquiry");
  expect(shows()).toBeNull();
  await open("Talking");
  await act(async () => shows().click());
  await tap("Save");
  expect(byKey("talk")?.visible).toBe(false);
  expect(byKey("new")?.visible).toBe(true);
});

it("moves a stage with the keyboard and keeps the first stage first", async () => {
  await render();
  expect(button("Move Enquiry")).toBeUndefined();
  const press = async (key: string) => {
    await act(async () => {
      button("Move Visit")!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
    await settle();
  };
  // Down the road is towards the new leads.
  await press("ArrowDown");
  await press("ArrowDown");
  await tap("Save");
  expect(sent()[1].map((item) => item.key)).toEqual([
    "new",
    "visit",
    "nc",
    "talk",
    "won",
    "lost",
  ]);
});

it("a finger never drags a stage", async () => {
  await render();
  const grip = button("Move Visit")!;
  const pointer = (type: string, y: number) =>
    Object.assign(new Event(type, { bubbles: true }), {
      pointerType: "touch",
      button: 0,
      clientY: y,
      pointerId: 1,
    });
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", 100));
    grip.dispatchEvent(pointer("pointermove", 400));
    grip.dispatchEvent(pointer("pointerup", 400));
  });
  expect(button("Save")).toBeUndefined();
});

it("removing a stage with leads asks where they go and moves them there", async () => {
  await render();
  await open("Talking");
  await tap("Remove this stage");
  expect(saveStages).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Where do 2 people go?");
  // Never back into the first stage.
  const choices = [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[data-sx-feature="org_setup_stage_editor_remove_to"]',
    ),
  ];
  expect(choices.map((item) => item.textContent)).toEqual([
    "No answer",
    "Visit",
  ]);
  await tap("Visit", choices[1]);
  expect(byKey("talk")?.archived).toBe(true);
  expect(sent()[3]).toEqual({ talk: "visit" });
});

it("changes what a stage means and adds a ready stage before Won", async () => {
  await render();
  await open("Visit");
  await tap("Interested");
  await tap("Add a stage");
  await tap("Payment pending");
  await tap("Save");
  expect(saveStages).toHaveBeenCalledTimes(1);
  expect(byKey("visit")).toMatchObject({
    kind: "interested",
    milestone: "qualified",
  });
  const order = sent()[1].map((item) => item.key ?? item.label);
  expect(order.indexOf("Payment pending")).toBe(order.indexOf("won") - 1);
  expect(
    sent()[1].find((item) => item.label === "Payment pending"),
  ).toMatchObject({ kind: "interested", milestone: "negotiation" });
});

it("takes a stage that was never saved off again without a trace", async () => {
  await render();
  await tap("Add a stage");
  await tap("Documents");
  await open("Documents");
  await tap("Remove this stage");
  // The list is as it was: nothing waits.
  expect(button("Save")).toBeUndefined();
  await open("Talking");
  await act(async () => shows().click());
  await tap("Save");
  expect(sent()[1].some((item) => item.label === "Documents")).toBe(false);
});

it("offers only the meanings a stage with people may take", async () => {
  await render();
  await open("Talking");
  // Two people stand there and talking has no twin: nothing to choose.
  expect(host.textContent).not.toContain("What it means");
  await open("No answer");
  expect(host.textContent).toContain("Every list keeps one Not reached.");
  expect(button("Remove this stage")).toBeUndefined();
});

it("offers the recommended stages only when the list differs, by matching stage", async () => {
  vi.mocked(previewTemplate).mockResolvedValue({
    template: "recommended",
    stages: [
      stage("new", "New Lead", "new", "lead"),
      stage("open_leads", "Open Leads", "follow_up", "contacted"),
      stage(
        "meeting_scheduled",
        "Meeting Scheduled",
        "interested",
        "appointment_booked",
      ),
    ],
    landings: [
      {
        fromKey: "talk",
        fromLabel: "Talking",
        toKey: "new",
        toLabel: "New Lead",
        leads: 2,
        choices: ["new", "open_leads", "meeting_scheduled"],
      },
    ],
  } as TemplatePreview);
  vi.mocked(applyTemplate).mockResolvedValue({ ...copy(), version: 5 });
  await render();
  await tap("Use recommended");
  // Before confirming: where today's leads go (phone personas, 1 Nov 2026).
  expect(
    document.querySelector('[aria-label="What moves where"]')?.textContent,
  ).toBe("2 people from Talking go to Open Leads");
  await tap("Use these stages");
  expect(applyTemplate).toHaveBeenCalledWith(3, "recommended", "main", {
    talk: "open_leads",
  });
});

it("hides Use recommended when the list is the recommended one", async () => {
  vi.mocked(readTemplates).mockResolvedValue(
    recommended(view.stages.map((item) => item.label)),
  );
  await render();
  expect(button("Use recommended")).toBeUndefined();
});

it("gives the road its room first, the preview under it where both don't fit", () => {
  // At 1280 px, beside the side lists, a name broke inside a word.
  const css = readFileSync(
    join(process.cwd(), "app/organisation/setup/stage-editor.module.css"),
    "utf8",
  );
  expect(css).toMatch(/\.editor \{\s*display: flex;\s*flex-wrap: wrap;/);
  const room = Number(css.match(/\.main \{\s*flex: \d+ 1 (\d+)px;/)?.[1]);
  expect(room).toBeGreaterThanOrEqual(340);
});
